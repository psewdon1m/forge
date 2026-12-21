use std::collections::VecDeque;

use super::*;

pub(super) const DRAFT_EDGE: u32 = 768;
pub(super) const DISPLAY_EDGE: u32 = 2304;
const SOURCE_BYTES: u64 = 96 * 1024 * 1024;
const STAGE_BYTES: u64 = 128 * 1024 * 1024;
const CACHE_HEADERS: usize = 32;

thread_local! {
    static HEADERS: RefCell<VecDeque<(Vec<u8>, Frame)>> = const { RefCell::new(VecDeque::new()) };
    static PROJECT: RefCell<Option<(Uuid, PathBuf)>> = const { RefCell::new(None) };
    static IMAGES: RefCell<Images<Vec<u8>>> = const { RefCell::new(Images::new(SOURCE_BYTES)) };
    static STAGES: RefCell<Images<Uuid>> = const { RefCell::new(Images::new(STAGE_BYTES)) };
}

struct Images<K> {
    entries: VecDeque<(K, Rc<WorkingImage>)>,
    bytes: u64,
    limit: u64,
}

impl<K: PartialEq> Images<K> {
    const fn new(limit: u64) -> Self {
        Self {
            entries: VecDeque::new(),
            bytes: 0,
            limit,
        }
    }

    fn get(&mut self, key: &K) -> Option<Rc<WorkingImage>> {
        let index = self.entries.iter().position(|(saved, _)| saved == key)?;
        let entry = self.entries.remove(index).expect("cached image");
        let image = Rc::clone(&entry.1);
        self.entries.push_back(entry);
        Some(image)
    }

    fn insert(&mut self, key: K, image: Rc<WorkingImage>) {
        let size = image.area() * 4;
        if size > self.limit {
            return;
        }
        while self.bytes + size > self.limit || self.entries.len() >= 48 {
            let (_, entry) = self.entries.pop_front().expect("cache capacity");
            self.bytes -= entry.area() * 4;
        }
        self.bytes += size;
        self.entries.push_back((key, image));
    }
}

pub(super) fn get_stage(key: Uuid) -> Option<Rc<WorkingImage>> {
    STAGES.with_borrow_mut(|stages| stages.get(&key))
}

pub(super) fn store_stage(key: Uuid, image: Rc<WorkingImage>) {
    STAGES.with_borrow_mut(|stages| stages.insert(key, image));
}

pub(super) fn start_project(id: Uuid, directory: &Path) {
    PROJECT.with_borrow_mut(|project| {
        if !project
            .as_ref()
            .is_some_and(|(saved, path)| *saved == id && path == directory)
        {
            *project = Some((id, directory.to_path_buf()));
            HEADERS.with_borrow_mut(VecDeque::clear);
            IMAGES.set(Images::new(SOURCE_BYTES));
            STAGES.set(Images::new(STAGE_BYTES));
            #[cfg(windows)]
            gpu::discard_source();
        }
    });
}

pub(super) fn stage_keys(
    steps: &[Step],
    scale: f64,
    full_project: Option<Uuid>,
) -> Result<Vec<Uuid>> {
    let mut keys = Vec::with_capacity(steps.len());
    let zero = vec![0; steps.len()];
    for step in steps {
        let inputs = step.inputs().map(|input| input.map(|index| keys[index]));
        let mut operation = step.clone();
        operation.remap(&zero);
        let fonts = matches!(operation, Step::Source(RenderSource::Text { .. }))
            .then(editor::font_revision);
        keys.push(render_version(&encode(&(
            operation,
            inputs,
            scale,
            fonts,
            full_project,
        ))?));
    }
    Ok(keys)
}

fn source_image(
    key: Vec<u8>,
    load: impl FnOnce() -> Result<Rc<WorkingImage>>,
) -> Result<Rc<WorkingImage>> {
    if let Some(image) = IMAGES.with_borrow_mut(|images| images.get(&key)) {
        return Ok(image);
    }
    let image = load()?;
    IMAGES.with_borrow_mut(|images| images.insert(key, image.clone()));
    Ok(image)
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

pub(super) fn scale(db: &Connection, root: &Dir, steps: &[Step], edge: u32) -> Result<f64> {
    let mut largest = edge;
    for step in steps {
        if let Step::Source(source) = step {
            let size = frame(db, root, source)?;
            largest = largest.max(size.width.max(size.height));
        }
    }
    Ok(f64::from(edge) / f64::from(largest))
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
    reduced_float(image, width, height)
}

fn reduced_float(image: &Rgba32FImage, width: u32, height: u32) -> Rgba32FImage {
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
        let frame = frame(db, root, source)?;
        let master_scale =
            f64::from(DISPLAY_EDGE) / f64::from(frame.width.max(frame.height).max(DISPLAY_EDGE));
        let master = || {
            source_image(encode(&(asset, settings.balance))?, || {
                let developed = AssetStore::open(root, db, false)?.develop_raw(
                    asset,
                    editor::RawDevelop {
                        exposure: 0.,
                        balance: settings.balance,
                    },
                )?;
                let image = if master_scale < 1. {
                    small_float(&developed, master_scale)
                } else {
                    developed
                };
                Ok(Rc::new(WorkingImage::Float(
                    image,
                    ColorEncoding::LinearSrgb,
                )))
            })
        };
        let base = if scale == master_scale {
            master()?
        } else {
            source_image(key, || {
                let master = master()?;
                let WorkingImage::Float(image, _) = master.as_ref() else {
                    unreachable!("RAW is linear float")
                };
                let (width, height) = size(frame.width, frame.height, scale);
                let pixels =
                    reduced_float(image, width.min(image.width()), height.min(image.height()));
                Ok(Rc::new(WorkingImage::Float(
                    pixels,
                    ColorEncoding::LinearSrgb,
                )))
            })?
        };
        if settings.exposure == 0. {
            return Ok(base);
        }
        let WorkingImage::Float(mut image, _) = Rc::unwrap_or_clone(base) else {
            unreachable!("RAW proxy is linear float")
        };
        editor::expose_raw(&mut image, settings.exposure);
        return Ok(Rc::new(WorkingImage::Float(
            image,
            ColorEncoding::LinearSrgb,
        )));
    }
    let key = encode(&(source, scale))?;
    source_image(key, || {
        let image = match source {
            RenderSource::ExrPass { asset, pass } => {
                let (image, linear) = AssetStore::open(root, db, false)?.exr_pass(asset, pass)?;
                WorkingImage::Float(
                    small_float(&image, scale),
                    ColorEncoding::from_linear(linear),
                )
            }
            _ => {
                if let Some(pixels) = source.reference_pixels(db, root)? {
                    return Ok(Rc::new(WorkingImage::Float(
                        small_float(&pixels, scale),
                        ColorEncoding::EncodedSrgb,
                    )));
                }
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_keys_reuse_unchanged_ancestors_and_ignore_plan_indices() {
        let image = |width| {
            Step::Source(RenderSource::Generator(Generator {
                frame: Frame { width, height: 256 },
                background: None,
            }))
        };
        let grade = |source, gain| Step::Grade {
            source,
            reference: None,
            settings: Grade {
                gain,
                ..Grade::default()
            },
            mode: GradeMode::Tonal,
            controls: ProcessingControls::default(),
        };
        let original = [image(384), grade(0, 1.4), grade(1, 2.)];
        let other_view = [image(320), image(384), grade(1, 1.4), grade(2, 3.)];
        let first = stage_keys(&original, 0.5, None).unwrap();
        let second = stage_keys(&other_view, 0.5, None).unwrap();
        assert_eq!(&first[..2], &second[1..3]);
        assert_ne!(first[2], second[3]);
        assert_ne!(first, stage_keys(&original, 1., None).unwrap());
        assert_ne!(
            stage_keys(&original, 1., None).unwrap(),
            stage_keys(&original, 1., Some(Uuid::new_v4())).unwrap()
        );
    }

    #[test]
    fn linear_preview_preserves_highlights_and_transparent_edges() {
        let mut image = Rgba32FImage::new(2, 1);
        image.put_pixel(0, 0, Rgba([2.8, -0.12, 0.5, 1.]));
        image.put_pixel(1, 0, Rgba([15., 20., 10., 0.]));
        assert_eq!(small_float(&image, 0.5).as_raw(), &[2.8, -0.12, 0.5, 0.5]);
    }
}
