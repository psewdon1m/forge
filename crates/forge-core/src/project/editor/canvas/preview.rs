use std::collections::VecDeque;

use super::*;

const EDGE: u32 = 768;
const CACHE_IMAGES: usize = 8;
const CACHE_HEADERS: usize = 32;

thread_local! {
    static HEADERS: RefCell<VecDeque<(Vec<u8>, Frame)>> = const { RefCell::new(VecDeque::new()) };
    static IMAGES: RefCell<VecDeque<(Vec<u8>, Rc<WorkingImage>)>> = const { RefCell::new(VecDeque::new()) };
}

fn hold<T>(
    cache: &mut VecDeque<(Vec<u8>, T)>,
    key: Vec<u8>,
    limit: usize,
    load: impl FnOnce() -> Result<T>,
) -> Result<T>
where
    T: Clone,
{
    if let Some(index) = cache.iter().position(|(saved, _)| *saved == key) {
        let entry = cache.remove(index).expect("cached source");
        let image = entry.1.clone();
        cache.push_back(entry);
        return Ok(image);
    }
    let value = load()?;
    if cache.len() >= limit {
        cache.pop_front();
    }
    cache.push_back((key, value.clone()));
    Ok(value)
}

pub(super) fn frame(db: &Connection, root: &Dir, source: &RenderSource) -> Result<Frame> {
    let key = match source {
        RenderSource::Asset(asset) | RenderSource::Raw { asset, .. } => {
            encode(&(asset, None::<&str>))?
        }
        RenderSource::ExrPass { asset, pass } => encode(&(asset, Some(pass)))?,
        _ => return source.frame(db, root),
    };
    HEADERS.with_borrow_mut(|cache| hold(cache, key, CACHE_HEADERS, || source.frame(db, root)))
}

pub(super) fn scale(db: &Connection, root: &Dir, steps: &[Step]) -> Result<f64> {
    let mut largest = EDGE;
    for step in steps {
        if let Step::Source(source) = step {
            let size = frame(db, root, source)?;
            largest = largest.max(size.width.max(size.height));
        }
    }
    Ok(f64::from(EDGE) / f64::from(largest))
}

fn size(width: u32, height: u32, scale: f64) -> (u32, u32) {
    let dimension = |n| (f64::from(n) * scale).round().max(1.) as u32;
    (dimension(width), dimension(height))
}

fn scaled(frame: Frame, scale: f64) -> Frame {
    let (width, height) = size(frame.width, frame.height, scale);
    Frame { width, height }
}

fn small_float(image: &Rgba32FImage, scale: f64) -> Rgba32FImage {
    let (width, height) = size(image.width(), image.height(), scale);
    if (width, height) == image.dimensions() {
        return image.clone();
    }
    // Preserve unclamped linear samples and weight RGB by coverage over each pixel area.
    let columns: Vec<_> = (0..width)
        .map(|x| x * image.width() / width..(x + 1) * image.width() / width)
        .collect();
    Rgba32FImage::from_fn(width, height, |x, y| {
        let rows = y * image.height() / height..(y + 1) * image.height() / height;
        let cols = &columns[x as usize];
        let pixels = (cols.end - cols.start) * (rows.end - rows.start);
        let mut rgb = [0.; 3];
        let mut alpha = 0.;
        for y in rows {
            for x in cols.clone() {
                let [r, g, b, a] = image.get_pixel(x, y).0;
                for (total, sample) in rgb.iter_mut().zip([r, g, b]) {
                    *total += sample * a;
                }
                alpha += a;
            }
        }
        if alpha <= 0. {
            return Rgba([0.; 4]);
        }
        let [r, g, b] = rgb.map(|value| value / alpha);
        Rgba([r, g, b, alpha / pixels as f32])
    })
}

pub(super) fn pixels(
    db: &Connection,
    root: &Dir,
    source: &RenderSource,
    scale: f64,
) -> Result<Rc<WorkingImage>> {
    match source {
        RenderSource::Generator(generator) => {
            let generator = Generator {
                frame: scaled(generator.frame, scale),
                background: generator.background.clone(),
            };
            return Ok(Rc::new(WorkingImage::Bytes(generator.pixels()?)));
        }
        RenderSource::Text { frame, settings } => {
            return Ok(Rc::new(WorkingImage::Bytes(
                settings.pixels(scaled(*frame, scale))?,
            )));
        }
        RenderSource::ShapeMask { frame, settings } => {
            return Ok(Rc::new(WorkingImage::Bytes(
                settings.preview(scale).pixels(scaled(*frame, scale))?,
            )));
        }
        _ => {}
    }
    if let RenderSource::Raw { asset, settings } = source {
        let key = encode(&(asset, settings.balance, scale))?;
        let base = IMAGES.with_borrow_mut(|cache| {
            hold(cache, key, CACHE_IMAGES, || {
                let developed = RAW_FRAME.with_borrow(|cached| {
                    cached.as_ref().and_then(|cached| {
                        (cached.asset == *asset && cached.settings.balance == settings.balance)
                            .then(|| (cached.image.clone(), cached.settings.exposure))
                    })
                });
                let (original, exposure) = match developed {
                    Some(existing) => existing,
                    None => {
                        let image = AssetStore::open(root, db, false)?.develop_raw(
                            asset,
                            editor::RawDevelop {
                                exposure: 0.,
                                balance: settings.balance,
                            },
                        )?;
                        (Rc::new(WorkingImage::Float(image, true)), 0.)
                    }
                };
                let WorkingImage::Float(image, _) = original.as_ref() else {
                    unreachable!("RAW is linear float")
                };
                let mut image = small_float(image, scale);
                expose(&mut image, -exposure);
                Ok(Rc::new(WorkingImage::Float(image, true)))
            })
        })?;
        if settings.exposure == 0. {
            return Ok(base);
        }
        let WorkingImage::Float(mut image, _) = Rc::unwrap_or_clone(base) else {
            unreachable!("RAW proxy is linear float")
        };
        expose(&mut image, settings.exposure);
        return Ok(Rc::new(WorkingImage::Float(image, true)));
    }
    let key = encode(&(source, scale))?;
    IMAGES.with_borrow_mut(|cache| {
        hold(cache, key, CACHE_IMAGES, || {
            let image = match source {
                RenderSource::ExrPass { asset, pass } => {
                    let (image, linear) =
                        AssetStore::open(root, db, false)?.exr_pass(asset, pass)?;
                    WorkingImage::Float(small_float(&image, scale), linear)
                }
                _ => {
                    let image = source.pixels(db, root)?;
                    let (width, height) = size(image.width(), image.height(), scale);
                    let image = if scale == 1. {
                        image
                    } else {
                        editor::resize(&image, width, height, &mut || Ok(()))?
                    };
                    WorkingImage::Bytes(image)
                }
            };
            Ok(Rc::new(image))
        })
    })
}

fn expose(image: &mut Rgba32FImage, stops: f32) {
    if stops == 0. {
        return;
    }
    let gain = stops.exp2();
    for pixel in image.pixels_mut() {
        for channel in &mut pixel.0[..3] {
            *channel *= gain;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_preview_preserves_highlights_and_transparent_edges() {
        let mut image = Rgba32FImage::new(2, 1);
        image.put_pixel(0, 0, Rgba([2.8, -0.12, 0.5, 1.]));
        image.put_pixel(1, 0, Rgba([15., 20., 10., 0.]));
        assert_eq!(small_float(&image, 0.5).as_raw(), &[2.8, -0.12, 0.5, 0.5]);
    }
}
