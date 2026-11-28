use std::{cell::RefCell, collections::BTreeMap};

use cosmic_text::{
    Attrs, Buffer, Color, Family, FontSystem, LegacyRenderer, Metrics, Renderer, Shaping, Style,
    SwashCache, UnderlineStyle, Weight, Wrap, fontdb, render_decoration,
};
use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_segmentation::UnicodeSegmentation;

use super::Frame;
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Slant {
    Normal,
    Italic,
    Oblique,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Automatic,
    LeftToRight,
    RightToLeft,
    Vertical,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LineDirection {
    Automatic,
    Forward,
    Reverse,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Text {
    pub content: String,
    pub font: String,
    pub weight: u16,
    pub slant: Slant,
    pub color: [u8; 4],
    pub size: f32,
    pub tracking: f32,
    pub line_spacing: f32,
    pub h_anchor: f32,
    pub v_anchor: f32,
    pub h_justify: f32,
    pub v_justify: f32,
    pub direction: Direction,
    pub line_direction: LineDirection,
    pub underline: bool,
    pub strikethrough: bool,
}

impl Text {
    pub(crate) fn validate(&self) -> Result<()> {
        if self.content.len() > 8 * 1024
            || self
                .content
                .match_indices(['\n', '\r'])
                .filter(|(index, newline)| {
                    *newline != "\r" || self.content.as_bytes().get(index + 1) != Some(&b'\n')
                })
                .count()
                >= 128
            || self
                .content
                .chars()
                .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
            || self.font.is_empty()
            || self.font.len() > 256
            || self.font.chars().any(char::is_control)
            || !(1..=1000).contains(&self.weight)
            || !(0.005..=0.5).contains(&self.size)
            || !(0.0..=3.0).contains(&self.tracking)
            || !(0.25..=4.0).contains(&self.line_spacing)
            || [self.h_anchor, self.v_anchor, self.h_justify, self.v_justify]
                .into_iter()
                .any(|v| !(-1.0..=1.0).contains(&v))
        {
            return Err(Error::Invalid(
                "Text content or settings exceed the supported range",
            ));
        }
        Ok(())
    }

    pub(crate) fn pixels(&self, frame: Frame) -> Result<RgbaImage> {
        frame.validate()?;
        self.validate()?;
        let mut image = RgbaImage::new(frame.width, frame.height);
        if self.content.trim().is_empty() || self.color[3] == 0 {
            return Ok(image);
        }
        FONTS.with_borrow_mut(|fonts| self.draw(frame, &mut image, fonts));
        Ok(image)
    }

    fn draw(&self, frame: Frame, image: &mut RgbaImage, fonts: &mut Fonts) {
        let size = (frame.height as f32 * self.size).max(1.0);
        let height = 1.2 * size * self.line_spacing;
        let family = if self.font != "sans-serif"
            && fonts.catalog.iter().any(|family| family.name == self.font)
        {
            Family::Name(&self.font)
        } else {
            Family::SansSerif
        };
        let style = match self.slant {
            Slant::Normal => Style::Normal,
            Slant::Italic => Style::Italic,
            Slant::Oblique => Style::Oblique,
        };
        let mut attrs = Attrs::new()
            .family(family)
            .style(style)
            .weight(Weight(self.weight))
            .letter_spacing((self.tracking - 1.0) * 0.16);
        if self.underline {
            attrs = attrs.underline(UnderlineStyle::Single);
        }
        if self.strikethrough {
            attrs = attrs.strikethrough();
        }
        let [r, g, b, alpha] = self.color;
        let color = Color::rgb(r, g, b);
        let mut cache = SwashCache::new();
        let mut buffer = Buffer::new_empty(Metrics::new(size, height));
        buffer.set_wrap(Wrap::None);
        let content = self.content.replace("\r\n", "\n").replace('\r', "\n");
        let position = |extent: f32, block: f32, justify, anchor| {
            extent * unit(justify) - block * unit(anchor)
        };
        if self.direction == Direction::Vertical {
            let columns: Vec<Vec<&str>> = content
                .split('\n')
                .map(|line| line.graphemes(true).collect())
                .collect();
            let rows = columns.iter().map(Vec::len).max().unwrap_or(0);
            let pitch = size * (0.75 + 0.25 * self.tracking);
            let left = position(
                frame.width as f32,
                columns.len() as f32 * height,
                self.h_justify,
                self.h_anchor,
            );
            let top = position(
                frame.height as f32,
                rows as f32 * pitch,
                self.v_justify,
                self.v_anchor,
            );
            let reverse = self.line_direction != LineDirection::Forward;
            for (column, cells) in columns.iter().enumerate() {
                let col = if reverse {
                    columns.len() - column - 1
                } else {
                    column
                };
                let x = left + col as f32 * height;
                if x + 2.0 * size < 0.0 || x - size > frame.width as f32 {
                    continue;
                }
                let offset = top + (rows - cells.len()) as f32 * pitch * unit(self.v_justify);
                for (row, cell) in cells.iter().enumerate() {
                    let y = offset + row as f32 * pitch;
                    if y + 2.0 * size < 0.0 || y - size > frame.height as f32 {
                        continue;
                    }
                    buffer.set_text(cell, &attrs, Shaping::Advanced, None);
                    buffer.shape_until_scroll(&mut fonts.system, false);
                    for run in buffer.layout_runs() {
                        let mut paint = Paint {
                            font_system: &mut fonts.system,
                            cache: &mut cache,
                            image,
                            color,
                            alpha,
                            size,
                        };
                        paint.run(
                            &run,
                            x + (height - run.line_w) * 0.5,
                            y + (pitch - height) * 0.5,
                        );
                    }
                }
            }
            return;
        }
        let content = match self.direction {
            Direction::LeftToRight => content
                .split('\n')
                .map(|line| format!("\u{200e}{line}"))
                .collect::<Vec<_>>()
                .join("\n"),
            Direction::RightToLeft => content
                .split('\n')
                .map(|line| format!("\u{200f}{line}"))
                .collect::<Vec<_>>()
                .join("\n"),
            _ => content,
        };
        buffer.set_text(&content, &attrs, Shaping::Advanced, None);
        buffer.shape_until_scroll(&mut fonts.system, false);
        let width = buffer
            .layout_runs()
            .map(|run| run.line_w)
            .fold(0.0, f32::max);
        let lines = content.split('\n').count();
        let left = position(frame.width as f32, width, self.h_justify, self.h_anchor);
        let top = position(
            frame.height as f32,
            lines as f32 * height,
            self.v_justify,
            self.v_anchor,
        );
        for run in buffer.layout_runs() {
            let x = left + (width - run.line_w) * unit(self.h_justify);
            let y = if self.line_direction == LineDirection::Reverse {
                top + ((lines - 1) as f32 - 2.0 * run.line_i as f32) * height
            } else {
                top
            };
            let mut paint = Paint {
                font_system: &mut fonts.system,
                cache: &mut cache,
                image,
                color,
                alpha,
                size,
            };
            paint.run(&run, x, y);
        }
    }
}

fn unit(value: f32) -> f32 {
    (value + 1.0) * 0.5
}

struct Paint<'a> {
    font_system: &'a mut FontSystem,
    cache: &'a mut SwashCache,
    image: &'a mut RgbaImage,
    color: Color,
    alpha: u8,
    size: f32,
}

impl Paint<'_> {
    fn run(&mut self, run: &cosmic_text::LayoutRun<'_>, x: f32, y: f32) {
        let (width, height) = (self.image.width() as i32, self.image.height() as i32);
        let baseline = y + run.line_y;
        if baseline + self.size * 2.0 < 0.0 || baseline - self.size * 2.0 > height as f32 {
            return;
        }
        let (left, top) = (x.round() as i32, y.round() as i32);
        let alpha = self.alpha;
        let mut mask_bytes: usize = self
            .cache
            .image_cache
            .values()
            .flatten()
            .map(|image| image.data.len())
            .sum();
        let mut renderer = LegacyRenderer {
            font_system: self.font_system,
            cache: self.cache,
            callback: |x: i32, y: i32, w: u32, h: u32, color: Color| {
                let [r, g, b, coverage] = color.as_rgba();
                let ink = ((u16::from(coverage) * u16::from(alpha) + 127) / 255) as u8;
                if ink == 0 {
                    return;
                }
                for dy in (y + top).max(0)..(y + top + h as i32).min(height) {
                    for dx in (x + left).max(0)..(x + left + w as i32).min(width) {
                        blend(
                            self.image.get_pixel_mut(dx as u32, dy as u32),
                            [r, g, b, ink],
                        );
                    }
                }
            },
        };
        for glyph in run.glyphs {
            let screen_x = x + glyph.x;
            if screen_x + self.size * 2.0 >= 0.0 && screen_x - self.size * 2.0 <= width as f32 {
                let physical = glyph.physical((0.0, run.line_y), 1.0);
                let key = physical.cache_key;
                let cached = renderer.cache.image_cache.contains_key(&key);
                renderer.glyph(physical, self.color);
                if !cached {
                    mask_bytes += renderer
                        .cache
                        .image_cache
                        .get(&key)
                        .and_then(Option::as_ref)
                        .map_or(0, |image| image.data.len());
                    if mask_bytes >= 16 * 1024 * 1024 || renderer.cache.image_cache.len() >= 512 {
                        renderer.cache.image_cache.clear();
                        mask_bytes = 0;
                    }
                }
            }
        }
        render_decoration(&mut renderer, run, self.color);
    }
}

fn blend(pixel: &mut Rgba<u8>, ink: [u8; 4]) {
    let f = u32::from(ink[3]) * 255;
    let b = u32::from(pixel[3]) * (255 - u32::from(ink[3]));
    let sum = f + b;
    for i in 0..3 {
        pixel[i] = ((u32::from(ink[i]) * f + u32::from(pixel[i]) * b + sum / 2) / sum) as u8;
    }
    pixel[3] = ((sum + 127) / 255) as u8;
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
struct FontFace {
    weight: u16,
    slant: Slant,
}

#[derive(Clone, Serialize)]
pub struct FontFamily {
    name: String,
    styles: Vec<FontFace>,
}

struct Fonts {
    system: FontSystem,
    catalog: Vec<FontFamily>,
    revision: String,
}

impl Fonts {
    fn new() -> Self {
        let mut system = FontSystem::new();
        let mut families: BTreeMap<String, Vec<FontFace>> = BTreeMap::new();
        let mut faces = Vec::new();
        for face in system.db().faces() {
            faces.push((&face.post_script_name, face.index, &face.source));
            let Some((name, _)) = face.families.first() else {
                continue;
            };
            let slant = match face.style {
                Style::Normal => Slant::Normal,
                Style::Italic => Slant::Italic,
                Style::Oblique => Slant::Oblique,
            };
            if name.len() <= 256 {
                families.entry(name.clone()).or_default().push(FontFace {
                    weight: face.weight.0,
                    slant,
                });
            }
        }
        faces.sort_unstable_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)));
        let mut hash = Sha256::new();
        for (name, index, source) in faces {
            hash.update(name.as_bytes());
            hash.update(index.to_le_bytes());
            let path = match source {
                fontdb::Source::File(path) | fontdb::Source::SharedFile(path, _) => Some(path),
                fontdb::Source::Binary(_) => None,
            };
            if let Some(metadata) = path.and_then(|path| path.metadata().ok()) {
                hash.update(metadata.len().to_le_bytes());
                if let Ok(time) = metadata.modified()
                    && let Ok(age) = time.duration_since(std::time::UNIX_EPOCH)
                {
                    hash.update(age.as_nanos().to_le_bytes());
                }
            }
        }
        if let Some(name) = [
            "Open Sans",
            "Arial",
            "DejaVu Sans",
            "Liberation Sans",
            "Segoe UI",
        ]
        .into_iter()
        .find(|name| families.contains_key(*name))
        .or_else(|| families.keys().next().map(String::as_str))
        {
            system.db_mut().set_sans_serif_family(name);
        }
        let sans_styles = families
            .get(system.db().family_name(&fontdb::Family::SansSerif))
            .cloned();
        if let Some(styles) = sans_styles {
            families.insert("sans-serif".into(), styles);
        }
        let catalog = families
            .into_iter()
            .take(2048)
            .map(|(name, mut styles)| {
                styles.sort_unstable();
                styles.dedup();
                FontFamily { name, styles }
            })
            .collect();
        Self {
            system,
            catalog,
            revision: format!("{:x}", hash.finalize()),
        }
    }
}

thread_local! { static FONTS: RefCell<Fonts> = RefCell::new(Fonts::new()); }

pub fn font_catalog() -> Vec<FontFamily> {
    FONTS.with_borrow(|fonts| fonts.catalog.clone())
}
pub(crate) fn font_revision() -> String {
    FONTS.with_borrow(|fonts| fonts.revision.clone())
}
