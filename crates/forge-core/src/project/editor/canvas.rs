use image::{Rgba, Rgba32FImage};
use std::{cell::RefCell, collections::HashMap, rc::Rc};

use super::*;
use crate::{
    editor::{
        Blur, Channels, ChromaRepresentation, ColorChannel, ComponentSettings, Contrast, Corrector,
        CorrectorScopes, Crop, CurveColorSpace, CurveInput, CurveOperation, Frame, Grade,
        GradeMode, InverseMatrix, Lens, Merge, PipelineDelivery, ProcessingControls, components,
    },
    scheme::{ImageInput, ShapeKind, SourcePort},
};

#[cfg(windows)]
mod gpu;
mod preview;

#[cfg(windows)]
#[derive(Clone, Copy)]
enum GpuStep {
    Transform(Transform),
    Tonal(Grade, ProcessingControls),
}

#[derive(Clone, Copy, Serialize)]
enum ComponentOutput {
    Image,
    Mask,
    Depth,
}

#[derive(Clone, Serialize)]
enum Step {
    Source(RenderSource),
    Grade {
        source: usize,
        reference: Option<usize>,
        settings: Grade,
        mode: GradeMode,
        controls: ProcessingControls,
    },
    Transform {
        source: usize,
        settings: Transform,
    },
    Crop {
        source: usize,
        settings: Crop,
    },
    Corrector {
        source: usize,
        reference: Option<usize>,
        settings: Box<Corrector>,
    },
    Curves {
        source: usize,
        operation: CurveOperation,
    },
    Contrast {
        source: usize,
        operations: Vec<Contrast>,
    },
    Blur {
        source: usize,
        settings: Blur,
    },
    Lens {
        source: usize,
        settings: Lens,
    },
    Invert {
        source: usize,
    },
    Component {
        source: usize,
        depth: Option<usize>,
        settings: ComponentSettings,
        output: ComponentOutput,
        version: &'static str,
    },
    Channels {
        source: usize,
        settings: Channels,
    },
    Channel {
        source: usize,
        channel: ColorChannel,
        chroma: Option<ChromaRepresentation>,
        premultiplied_alpha: bool,
    },
    Merge {
        background: usize,
        foreground: usize,
        mask: Option<usize>,
        settings: Merge,
    },
    InverseMatrix {
        luma: usize,
        blue: usize,
        red: usize,
        alpha: Option<usize>,
        operation: InverseMatrix,
    },
}

impl Step {
    fn inputs(&self) -> [Option<usize>; 4] {
        match *self {
            Self::Source(_) => [None; 4],
            Self::Transform { source, .. }
            | Self::Crop { source, .. }
            | Self::Curves { source, .. }
            | Self::Contrast { source, .. }
            | Self::Blur { source, .. }
            | Self::Lens { source, .. }
            | Self::Invert { source }
            | Self::Channels { source, .. }
            | Self::Channel { source, .. } => [Some(source), None, None, None],
            Self::Component { source, depth, .. } => [Some(source), depth, None, None],
            Self::Corrector {
                source, reference, ..
            }
            | Self::Grade {
                source, reference, ..
            } => [Some(source), reference, None, None],
            Self::Merge {
                background,
                foreground,
                mask,
                ..
            } => [Some(background), Some(foreground), mask, None],
            Self::InverseMatrix {
                luma,
                blue,
                red,
                alpha,
                ..
            } => [Some(luma), Some(blue), Some(red), alpha],
        }
    }

    fn remap(&mut self, indices: &[usize]) {
        match self {
            Self::Source(_) => {}
            Self::Transform { source, .. }
            | Self::Crop { source, .. }
            | Self::Curves { source, .. }
            | Self::Contrast { source, .. }
            | Self::Blur { source, .. }
            | Self::Lens { source, .. }
            | Self::Invert { source }
            | Self::Channels { source, .. }
            | Self::Channel { source, .. } => *source = indices[*source],
            Self::Component { source, depth, .. } => {
                *source = indices[*source];
                *depth = depth.map(|index| indices[index]);
            }
            Self::Corrector {
                source, reference, ..
            }
            | Self::Grade {
                source, reference, ..
            } => {
                *source = indices[*source];
                *reference = reference.map(|index| indices[index]);
            }
            Self::Merge {
                background,
                foreground,
                mask,
                ..
            } => {
                *background = indices[*background];
                *foreground = indices[*foreground];
                *mask = mask.map(|index| indices[index]);
            }
            Self::InverseMatrix {
                luma,
                blue,
                red,
                alpha,
                ..
            } => {
                *luma = indices[*luma];
                *blue = indices[*blue];
                *red = indices[*red];
                *alpha = alpha.map(|index| indices[index]);
            }
        }
    }
}

#[derive(Clone)]
enum WorkingImage {
    Bytes(RgbaImage),
    Float(Rgba32FImage, ColorEncoding),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ColorEncoding {
    LinearSrgb,
    EncodedSrgb,
}

impl ColorEncoding {
    fn from_linear(linear: bool) -> Self {
        if linear {
            Self::LinearSrgb
        } else {
            Self::EncodedSrgb
        }
    }
}

struct RawFrame {
    asset: AssetRef,
    settings: editor::RawDevelop,
    image: Rc<WorkingImage>,
}

thread_local! {
    static RAW_FRAME: RefCell<Option<RawFrame>> = const { RefCell::new(None) };
}

fn developed_raw(
    db: &Connection,
    root: &Dir,
    asset: &AssetRef,
    settings: editor::RawDevelop,
) -> Result<Rc<WorkingImage>> {
    let store = AssetStore::open(root, db, false)?;
    RAW_FRAME.with_borrow_mut(|saved| {
        if let Some(frame) = saved.as_ref()
            && frame.asset == *asset
            && frame.settings == settings
        {
            store.open_verified_blob(asset, || Ok(()))?;
            return Ok(frame.image.clone());
        }
        *saved = None;
        #[cfg(windows)]
        gpu::discard_source();
        let image = Rc::new(WorkingImage::Float(
            store.develop_raw(asset, settings)?,
            ColorEncoding::LinearSrgb,
        ));
        // Keep one float image up to 640 MB, including a full 40 MP camera frame.
        if image.area() <= 160_000_000 {
            *saved = Some(RawFrame {
                asset: asset.clone(),
                settings,
                image: image.clone(),
            });
        }
        Ok(image)
    })
}

impl WorkingImage {
    fn write_sample(self, output: &mut impl Write, mode: editor::ScopeSample) -> Result<()> {
        if mode == editor::ScopeSample::Native {
            return Err(Error::Invalid(
                "Native RGB requires an unprocessed source file",
            ));
        }
        if mode == editor::ScopeSample::Exposure
            && let Self::Float(image, encoding) = &self
        {
            let id = if *encoding == ColorEncoding::LinearSrgb {
                1
            } else {
                2
            };
            return crate::assets::write_exposure_scope(output, image, id);
        }
        self.write_scope(output)
    }

    fn write_scope(self, output: &mut impl Write) -> Result<()> {
        let range = match &self {
            Self::Float(image, ColorEncoding::LinearSrgb) => Some(SceneRange::measure(image)),
            _ => None,
        };
        let image = self.display();
        crate::assets::write_scope_header(output, image.width(), image.height())?;
        output.write_all(image.as_raw())?;
        if let Some(range) = range {
            output.write_all(b"FSR1")?;
            output.write_all(&range.above_white.to_le_bytes())?;
            output.write_all(&range.below_black.to_le_bytes())?;
            output.write_all(&range.peak.to_le_bytes())?;
        }
        Ok(())
    }

    fn invert(self) -> Self {
        match self {
            Self::Bytes(mut image) => {
                image::imageops::invert(&mut image);
                Self::Bytes(image)
            }
            float => {
                let mut image = float.float(false);
                image::imageops::invert(&mut image);
                Self::Float(image, ColorEncoding::EncodedSrgb)
            }
        }
    }

    fn select_channels(self, settings: Channels) -> Self {
        match self {
            Self::Bytes(image) => Self::Bytes(settings.render(image)),
            Self::Float(image, linear) => Self::Float(settings.render_float(image), linear),
        }
    }

    fn unpremultiply(self) -> Self {
        let linear = self.linear();
        let mut image = self.float(linear);
        for pixel in image.pixels_mut() {
            let [r, g, b, alpha] = pixel.0;
            let rgb = if alpha > 0. {
                [r / alpha, g / alpha, b / alpha]
            } else {
                [0.; 3]
            };
            pixel.0 = [rgb[0], rgb[1], rgb[2], alpha];
        }
        Self::Float(image, ColorEncoding::from_linear(linear))
    }

    fn grade_display_domain(self, grade: impl FnOnce(Rgba32FImage) -> Rgba32FImage) -> Self {
        let linear = self.linear();
        let adjusted = Self::Float(grade(self.float(false)), ColorEncoding::EncodedSrgb);
        Self::Float(adjusted.float(linear), ColorEncoding::from_linear(linear))
    }

    fn area(&self) -> u64 {
        let (width, height, cost) = match self {
            Self::Bytes(image) => (image.width(), image.height(), 1),
            Self::Float(image, _) => (image.width(), image.height(), 4),
        };
        u64::from(width) * u64::from(height) * cost
    }

    fn float(self, linear: bool) -> Rgba32FImage {
        let srgb_to_linear = |value: f32| {
            if value <= 0.04045 {
                value / 12.92
            } else {
                ((value + 0.055) / 1.055).powf(2.4)
            }
        };
        match self {
            Self::Float(image, current) if current == ColorEncoding::from_linear(linear) => image,
            Self::Float(mut image, _) => {
                for pixel in image.pixels_mut() {
                    for color in &mut pixel.0[..3] {
                        *color = if linear {
                            srgb_to_linear(*color)
                        } else {
                            linear_to_srgb(*color)
                        };
                    }
                }
                image
            }
            Self::Bytes(image) => Rgba32FImage::from_fn(image.width(), image.height(), |x, y| {
                let mut components = image.get_pixel(x, y).0.map(|value| f32::from(value) / 255.);
                if linear {
                    for value in &mut components[..3] {
                        *value = srgb_to_linear(*value);
                    }
                }
                Rgba(components)
            }),
        }
    }

    fn display(self) -> RgbaImage {
        match self {
            Self::Bytes(image) => image,
            Self::Float(image, encoding) => {
                RgbaImage::from_fn(image.width(), image.height(), |x, y| {
                    let [r, g, b, a] = image.get_pixel(x, y).0;
                    let [r, g, b] = if encoding == ColorEncoding::LinearSrgb {
                        [r, g, b].map(linear_to_srgb)
                    } else {
                        [r, g, b]
                    };
                    Rgba([r, g, b, a].map(|value| (value.clamp(0., 1.) * 255.).round() as u8))
                })
            }
        }
    }

    fn linear(&self) -> bool {
        matches!(self, Self::Float(_, ColorEncoding::LinearSrgb))
    }
}

#[derive(Default)]
struct SceneRange {
    above_white: u32,
    below_black: u32,
    peak: f32,
}

impl SceneRange {
    fn measure(image: &Rgba32FImage) -> Self {
        let mut range = Self::default();
        for &Rgba([r, g, b, alpha]) in image.pixels() {
            if alpha > 0. {
                let peak = r.max(g).max(b);
                range.peak = range.peak.max(peak);
                range.above_white += u32::from(peak > 1.);
                range.below_black += u32::from(r.min(g).min(b) < 0.);
            }
        }
        range
    }
}

fn linear_to_srgb(value: f32) -> f32 {
    if value <= 0.0031308 {
        value * 12.92
    } else {
        1.055 * value.powf(1. / 2.4) - 0.055
    }
}

struct Plan {
    preview_scale: Option<f64>,
    preview_keys: Option<Vec<Uuid>>,
    output: usize,
    steps: Vec<Step>,
    input_frame: Option<Frame>,
    delivery: PipelineDelivery,
}

#[derive(Clone, Copy)]
enum Target {
    Export,
    View(Uuid),
    Scope(Uuid),
    Corrector(Uuid),
    CurvesInput(Uuid),
    Input(Uuid, ImageInput),
}

impl Target {
    fn selects(self, element: &scheme::Element) -> bool {
        match self {
            Self::Export => element.kind == ShapeKind::Export,
            Self::View(id) => {
                element.id == id
                    && (matches!(element.kind, ShapeKind::View | ShapeKind::Lens)
                        || element.component.is_some())
            }
            Self::Scope(id) => element.id == id && element.kind.is_scope(),
            Self::Corrector(id) => element.id == id && element.kind == ShapeKind::Corrector,
            Self::CurvesInput(id) => element.id == id && element.kind == ShapeKind::Curves,
            Self::Input(id, port) => {
                element.id == id
                    && matches!(
                        (element.kind, port),
                        (ShapeKind::View, ImageInput::Image | ImageInput::Reference)
                            | (
                                ShapeKind::Crop
                                    | ShapeKind::AutoMask
                                    | ShapeKind::SelectObject
                                    | ShapeKind::Parallax,
                                ImageInput::Image
                            )
                            | (ShapeKind::Parallax, ImageInput::Depth)
                    )
            }
        }
    }
}

impl Plan {
    fn resolve(
        db: &Connection,
        root: &Dir,
        space: &Space,
        editor: Uuid,
        target: Target,
        override_input: Option<AssetRef>,
    ) -> Result<Option<Self>> {
        Self::resolve_with_draft(db, root, space, editor, target, override_input, None)
    }

    fn resolve_with_draft(
        db: &Connection,
        root: &Dir,
        space: &Space,
        editor: Uuid,
        target: Target,
        override_input: Option<AssetRef>,
        draft: Option<&scheme::Document>,
    ) -> Result<Option<Self>> {
        let mut resolver = Resolver {
            db,
            root,
            space,
            draft: draft.map(|canvas| (editor, canvas)),
            override_input: override_input.map(|asset| (editor, asset)),
            source_assets: HashMap::new(),
            steps: Vec::new(),
            results: HashMap::new(),
            input_frames: HashMap::new(),
            delivery: PipelineDelivery::Auto,
            scope_node: match target {
                Target::Corrector(id) => Some((editor, id)),
                _ => None,
            },
            input_preview: match target {
                Target::Input(id, port) => Some((editor, id, port)),
                Target::CurvesInput(id) => Some((editor, id, ImageInput::Image)),
                _ => None,
            },
        };
        let Some(output) = resolver.editor(editor, target, 0)? else {
            return Ok(None);
        };
        let input_frame = if matches!(target, Target::Input(_, ImageInput::Image)) {
            Some(resolver.dimensions(output)?)
        } else {
            None
        };
        // Source images used only to discover a frame size do not affect the render key.
        let mut used = vec![false; resolver.steps.len()];
        used[output] = true;
        for (index, step) in resolver.steps.iter().enumerate().rev() {
            if used[index] {
                for input in step.inputs().into_iter().flatten() {
                    used[input] = true;
                }
            }
        }
        let mut indices = vec![0; used.len()];
        let mut steps = Vec::new();
        for (index, mut step) in resolver.steps.into_iter().enumerate() {
            if used[index] {
                step.remap(&indices);
                indices[index] = steps.len();
                steps.push(step);
            }
        }
        let preview_keys = if matches!(target, Target::Export) {
            Some(preview::stage_keys(&steps, 1., Some(space.project_id))?)
        } else {
            None
        };
        Ok(Some(Self {
            preview_scale: None,
            preview_keys,
            output: indices[output],
            steps,
            input_frame,
            delivery: resolver.delivery,
        }))
    }

    fn linear(&self) -> Option<(&RenderSource, Vec<Transform>)> {
        let mut current = self.output;
        let mut transforms = Vec::new();
        loop {
            match &self.steps[current] {
                Step::Source(source) => {
                    transforms.reverse();
                    return Some((source, transforms));
                }
                Step::Transform { source, settings } => {
                    transforms.push(*settings);
                    current = *source;
                }
                Step::Merge { .. }
                | Step::Crop { .. }
                | Step::Corrector { .. }
                | Step::Curves { .. }
                | Step::Contrast { .. }
                | Step::Blur { .. }
                | Step::Lens { .. }
                | Step::Invert { .. }
                | Step::Channels { .. }
                | Step::Channel { .. }
                | Step::InverseMatrix { .. }
                | Step::Component { .. }
                | Step::Grade { .. } => return None,
            }
        }
    }

    fn render(&self, db: &Connection, root: &Dir) -> Result<Vec<u8>> {
        editor::encode_output(self.pixels(db, root, None)?, OutputFormat::Png, || Ok(()))
    }

    fn render_delivery(&self, db: &Connection, root: &Dir) -> Result<Vec<u8>> {
        if self.delivery != PipelineDelivery::LinearExr {
            return self.render(db, root);
        }
        let image = self.working(db, root, self.output, None)?;
        let WorkingImage::Float(pixels, ColorEncoding::LinearSrgb) = image.as_ref() else {
            return Err(Error::Invalid(
                "Connect a linear RGB source to export OpenEXR",
            ));
        };
        crate::assets::encode_linear_exr(pixels)
    }

    fn pixels(
        &self,
        db: &Connection,
        root: &Dir,
        scopes: Option<&mut CorrectorScopes>,
    ) -> Result<RgbaImage> {
        #[cfg(windows)]
        if scopes.is_none() && editor::hardware_acceleration() {
            return self.accelerated_pixels(db, root);
        }
        #[cfg(windows)]
        if !editor::hardware_acceleration() {
            gpu::discard_source();
        }
        Ok(Rc::unwrap_or_clone(self.working(db, root, self.output, scopes)?).display())
    }

    #[cfg(windows)]
    fn accelerated_pixels(&self, db: &Connection, root: &Dir) -> Result<RgbaImage> {
        let mut start = self.output;
        let mut steps = Vec::new();
        let mut keys = Vec::new();
        loop {
            let (source, step) = match self.steps[start] {
                Step::Transform { source, settings } => (
                    source,
                    GpuStep::Transform(settings.preview(self.preview_scale.unwrap_or(1.))),
                ),
                Step::Grade {
                    source,
                    reference: None,
                    settings,
                    mode: GradeMode::Tonal,
                    controls,
                } => (source, GpuStep::Tonal(settings, controls)),
                _ => break,
            };
            steps.push(step);
            keys.push(self.preview_keys.as_ref().map(|keys| keys[start]));
            start = source;
        }
        let source = self.working(db, root, start, None)?;
        steps.reverse();
        keys.reverse();
        if (!steps.is_empty() || matches!(source.as_ref(), WorkingImage::Float(..)))
            && let Some(output) = gpu::render(&source, &steps, &keys)
        {
            return Ok(output);
        }
        let mut image = Rc::unwrap_or_clone(source);
        for step in steps {
            image = match step {
                GpuStep::Transform(settings) => match image {
                    WorkingImage::Bytes(image) => WorkingImage::Bytes(settings.render(image)),
                    WorkingImage::Float(image, linear) => {
                        WorkingImage::Float(settings.render_float(image), linear)
                    }
                },
                GpuStep::Tonal(settings, controls) => {
                    let linear = image.linear();
                    WorkingImage::Float(
                        settings.apply(GradeMode::Tonal, controls, image.float(linear), None),
                        ColorEncoding::from_linear(linear),
                    )
                }
            };
        }
        Ok(image.display())
    }

    fn working(
        &self,
        db: &Connection,
        root: &Dir,
        output: usize,
        mut scopes: Option<&mut CorrectorScopes>,
    ) -> Result<Rc<WorkingImage>> {
        let mut uses = vec![0usize; self.steps.len()];
        let mut images: Vec<Option<Rc<WorkingImage>>> = vec![None; self.steps.len()];
        let keys = self.preview_keys.as_deref().filter(|_| scopes.is_none());
        uses[output] = 1;
        for (index, step) in self.steps.iter().enumerate().rev() {
            if uses[index] == 0 {
                continue;
            }
            if let Some(image) = keys.and_then(|keys| preview::get_stage(keys[index])) {
                images[index] = Some(image);
                continue;
            }
            for input in step.inputs().into_iter().flatten() {
                uses[input] += 1;
            }
        }
        let mut working_pixels = 0u64;
        for (index, step) in self.steps.iter().enumerate() {
            if uses[index] == 0 {
                continue;
            }
            let cached = images[index].take();
            let mut take = |input: usize| {
                uses[input] -= 1;
                if uses[input] == 0 {
                    let image = images[input].take().expect("resolved Editor input");
                    working_pixels -= image.area();
                    image
                } else {
                    images[input]
                        .as_ref()
                        .expect("resolved Editor input")
                        .clone()
                }
            };
            let cache_stage = cached.is_none()
                && (self.preview_scale.is_none() || !matches!(step, Step::Source(_)));
            let image = if let Some(image) = cached {
                image
            } else if let (Some(scale), Step::Source(source)) = (self.preview_scale, step) {
                preview::pixels(db, root, source, scale)?
            } else if let Step::Source(RenderSource::Raw { asset, settings }) = step {
                developed_raw(db, root, asset, *settings)?
            } else {
                Rc::new(match *step {
                    Step::Source(RenderSource::ExrPass {
                        ref asset,
                        ref pass,
                    }) => {
                        let (image, color) =
                            AssetStore::open(root, db, false)?.exr_pass(asset, pass)?;
                        WorkingImage::Float(image, ColorEncoding::from_linear(color))
                    }
                    Step::Source(ref source) => match source.reference_pixels(db, root)? {
                        Some(pixels) => WorkingImage::Float(pixels, ColorEncoding::EncodedSrgb),
                        None => WorkingImage::Bytes(source.pixels(db, root)?),
                    },
                    Step::Grade {
                        source,
                        reference,
                        settings,
                        mode,
                        controls,
                    } => {
                        let source = Rc::unwrap_or_clone(take(source));
                        let linear = source.linear();
                        let reference =
                            reference.map(|input| Rc::unwrap_or_clone(take(input)).float(linear));
                        WorkingImage::Float(
                            settings.apply(
                                mode,
                                controls,
                                source.float(linear),
                                reference.as_ref(),
                            ),
                            ColorEncoding::from_linear(linear),
                        )
                    }
                    Step::Transform { source, settings } => {
                        let settings = settings.preview(self.preview_scale.unwrap_or(1.));
                        let image = Rc::unwrap_or_clone(take(source));
                        match image {
                            WorkingImage::Bytes(image) => {
                                WorkingImage::Bytes(settings.render(image))
                            }
                            WorkingImage::Float(image, linear) => {
                                WorkingImage::Float(settings.render_float(image), linear)
                            }
                        }
                    }
                    Step::Crop { source, settings } => match Rc::unwrap_or_clone(take(source)) {
                        WorkingImage::Bytes(image) => WorkingImage::Bytes(settings.render(image)?),
                        WorkingImage::Float(image, linear) => {
                            WorkingImage::Float(settings.render_float(image)?, linear)
                        }
                    },
                    Step::Curves {
                        source,
                        ref operation,
                    } => match Rc::unwrap_or_clone(take(source)) {
                        WorkingImage::Bytes(image) => WorkingImage::Bytes(operation.render(image)),
                        image => image.grade_display_domain(|image| operation.render_float(image)),
                    },
                    Step::Contrast {
                        source,
                        ref operations,
                    } => match Rc::unwrap_or_clone(take(source)) {
                        WorkingImage::Bytes(image) => {
                            WorkingImage::Bytes(Contrast::render(operations, image))
                        }
                        WorkingImage::Float(image, linear) => {
                            WorkingImage::Float(Contrast::render_float(operations, image), linear)
                        }
                    },
                    Step::Blur { source, settings } => {
                        let settings = settings.preview(self.preview_scale.unwrap_or(1.));
                        match Rc::unwrap_or_clone(take(source)) {
                            WorkingImage::Bytes(image) => {
                                WorkingImage::Bytes(settings.render(image))
                            }
                            WorkingImage::Float(image, linear) => {
                                WorkingImage::Float(settings.render_float(image), linear)
                            }
                        }
                    }
                    Step::Lens { source, settings } => match Rc::unwrap_or_clone(take(source)) {
                        WorkingImage::Bytes(image) => WorkingImage::Bytes(settings.render(image)),
                        WorkingImage::Float(image, linear) => {
                            WorkingImage::Float(settings.render_float(image), linear)
                        }
                    },
                    Step::Component {
                        source,
                        depth,
                        ref settings,
                        output,
                        ..
                    } => {
                        let source = Rc::unwrap_or_clone(take(source)).display();
                        let depth = depth.map(|input| Rc::unwrap_or_clone(take(input)).display());
                        WorkingImage::Bytes(component_pixels(source, depth, settings, output)?)
                    }
                    Step::Invert { source } => Rc::unwrap_or_clone(take(source)).invert(),
                    Step::Channels { source, settings } => {
                        Rc::unwrap_or_clone(take(source)).select_channels(settings)
                    }
                    Step::Channel {
                        source,
                        channel,
                        chroma,
                        premultiplied_alpha,
                    } => {
                        let image = Rc::unwrap_or_clone(take(source));
                        let image = if premultiplied_alpha {
                            image.unpremultiply()
                        } else {
                            image
                        };
                        WorkingImage::Float(
                            channel.render_encoded(image.float(false), chroma.unwrap_or_default()),
                            ColorEncoding::EncodedSrgb,
                        )
                    }
                    Step::Corrector {
                        source,
                        reference,
                        ref settings,
                    } => {
                        let source = Rc::unwrap_or_clone(take(source));
                        let reference = reference.map(|input| Rc::unwrap_or_clone(take(input)));
                        let scopes = if index == output { scopes.take() } else { None };
                        match source {
                            WorkingImage::Bytes(image) => {
                                let reference = reference.map(WorkingImage::display);
                                WorkingImage::Bytes(settings.render(
                                    image,
                                    reference.as_ref(),
                                    scopes,
                                ))
                            }
                            image => image.grade_display_domain(|image| {
                                let reference = reference.map(|image| image.float(false));
                                settings.render_float(image, reference.as_ref(), scopes)
                            }),
                        }
                    }
                    Step::Merge {
                        background,
                        foreground,
                        mask,
                        settings,
                    } => {
                        let background = Rc::unwrap_or_clone(take(background));
                        let foreground = Rc::unwrap_or_clone(take(foreground));
                        let mask = mask.map(|input| Rc::unwrap_or_clone(take(input)));
                        if matches!(background, WorkingImage::Float(..))
                            || matches!(foreground, WorkingImage::Float(..))
                        {
                            let linear = background.linear() || foreground.linear();
                            WorkingImage::Float(
                                settings.render_float(
                                    &background.float(linear),
                                    &foreground.float(linear),
                                    mask.map(|image| image.float(false)).as_ref(),
                                ),
                                ColorEncoding::from_linear(linear),
                            )
                        } else {
                            WorkingImage::Bytes(settings.render(
                                &background.display(),
                                &foreground.display(),
                                mask.map(WorkingImage::display).as_ref(),
                            ))
                        }
                    }
                    Step::InverseMatrix {
                        luma,
                        blue,
                        red,
                        alpha,
                        operation,
                    } => {
                        let mut image = |input| Rc::unwrap_or_clone(take(input)).float(false);
                        let luma = image(luma);
                        let blue = image(blue);
                        let red = image(red);
                        let alpha = alpha.map(image);
                        WorkingImage::Float(
                            operation.render(luma, &blue, &red, alpha.as_ref())?,
                            ColorEncoding::EncodedSrgb,
                        )
                    }
                })
            };
            working_pixels += image.area();
            if working_pixels > 230_000_000 {
                return Err(Error::Link(
                    "EDITOR_RENDER",
                    "Too many full-resolution layers are in use at once",
                ));
            }
            if cache_stage && let Some(keys) = keys {
                preview::store_stage(keys[index], image.clone());
            }
            images[index] = Some(image);
        }
        Ok(images[output].take().expect("resolved Editor output"))
    }
}

impl RenderSource {
    fn reference_pixels(&self, db: &Connection, root: &Dir) -> Result<Option<Rgba32FImage>> {
        let Self::Asset(asset) = self else {
            return Ok(None);
        };
        if !crate::reference_monitor::is_asset(asset) {
            return Ok(None);
        }
        let (image, _) =
            AssetStore::open(root, db, false)?.analysis_image(asset, &mut || Ok(()))?;
        Ok(Some(image.into_rgba32f()))
    }

    fn frame(&self, db: &Connection, root: &Dir) -> Result<Frame> {
        match self {
            Self::Asset(asset) => {
                let [width, height] =
                    AssetStore::open(root, db, false)?.editor_dimensions(asset)?;
                Ok(Frame { width, height })
            }
            Self::Generator(generator) => Ok(generator.frame),
            Self::Text { frame, .. } | Self::ShapeMask { frame, .. } => Ok(*frame),
            Self::Raw { asset, .. } => {
                let profile = AssetStore::open(root, db, false)?.raw_profile(asset)?;
                Ok(Frame {
                    width: profile.width,
                    height: profile.height,
                })
            }
            Self::ExrPass { asset, pass } => {
                let catalog = AssetStore::open(root, db, false)?.exr_catalog(asset)?;
                let item = catalog
                    .passes
                    .iter()
                    .find(|item| item.id == *pass)
                    .ok_or(Error::AssetUnavailable)?;
                Ok(Frame {
                    width: item.width,
                    height: item.height,
                })
            }
        }
    }
}

struct Resolver<'a> {
    db: &'a Connection,
    draft: Option<(Uuid, &'a scheme::Document)>,
    override_input: Option<(Uuid, AssetRef)>,
    source_assets: HashMap<Uuid, Option<AssetRef>>,
    root: &'a Dir,
    space: &'a Space,
    steps: Vec<Step>,
    results: HashMap<(Uuid, Uuid), Option<usize>>,
    input_frames: HashMap<Uuid, Option<Frame>>,
    scope_node: Option<(Uuid, Uuid)>,
    input_preview: Option<(Uuid, Uuid, ImageInput)>,
    delivery: PipelineDelivery,
}

impl Resolver<'_> {
    fn push(&mut self, step: Step) -> Result<Option<usize>> {
        if self.steps.len() >= 128 {
            return Err(Error::Limit);
        }
        let index = self.steps.len();
        self.steps.push(step);
        Ok(Some(index))
    }

    fn dimensions(&self, mut index: usize) -> Result<Frame> {
        loop {
            match &self.steps[index] {
                Step::Source(source) => {
                    return if self.draft.is_some() {
                        preview::frame(self.db, self.root, source)
                    } else {
                        source.frame(self.db, self.root)
                    };
                }
                Step::Transform { source, .. }
                | Step::Grade { source, .. }
                | Step::Corrector { source, .. }
                | Step::Curves { source, .. }
                | Step::Contrast { source, .. }
                | Step::Blur { source, .. }
                | Step::Lens { source, .. }
                | Step::Invert { source }
                | Step::Channels { source, .. }
                | Step::Channel { source, .. }
                | Step::Component { source, .. } => index = *source,
                Step::Crop { source, settings } => {
                    return Ok(settings.dimensions(self.dimensions(*source)?));
                }
                Step::Merge { background, .. } => index = *background,
                Step::InverseMatrix { luma, .. } => index = *luma,
            }
        }
    }

    fn linked_input(&mut self, id: Uuid, depth: usize) -> Result<Option<usize>> {
        if let Some((editor, asset)) = &self.override_input
            && *editor == id
        {
            return self.push(Step::Source(RenderSource::Asset(asset.clone())));
        }
        match editor_input(self.space, id) {
            Some(Node {
                content: Content::Asset { asset },
                ..
            }) if editor::accepts_format(asset.format) => {
                self.push(Step::Source(RenderSource::Asset(asset.clone())))
            }
            Some(Node {
                id,
                content: Content::Portal { type_id, .. },
                ..
            }) if type_id == editor::TYPE_ID => self.editor(*id, Target::Export, depth + 1),
            Some(source) if crate::reference_monitor::is_monitor(&source.content) => {
                let asset = crate::reference_monitor::asset(&source.content)?
                    .ok_or(Error::AssetUnavailable)?;
                self.push(Step::Source(RenderSource::Asset(asset)))
            }
            Some(source) if matches!(&source.content, Content::Portal { type_id, .. } if type_id == GALLERY) =>
            {
                if !self.source_assets.contains_key(&source.id) {
                    self.source_assets
                        .insert(source.id, first_pipeline_asset(self.db, source)?);
                }
                match self.source_assets.get(&source.id).cloned().flatten() {
                    Some(asset) => self.push(Step::Source(RenderSource::Asset(asset))),
                    None => Ok(None),
                }
            }
            _ => Ok(None),
        }
    }

    fn frame(
        &mut self,
        id: Uuid,
        canvas: &scheme::Document,
        depth: usize,
    ) -> Result<Option<Frame>> {
        let linked = if let Some(frame) = self.input_frames.get(&id) {
            *frame
        } else {
            let input = self.linked_input(id, depth)?;
            let frame = input.map(|index| self.dimensions(index)).transpose()?;
            self.input_frames.insert(id, frame);
            frame
        };
        Ok(linked.or_else(|| canvas.elements.iter().find_map(|node| node.frame)))
    }

    fn editor(&mut self, id: Uuid, target: Target, depth: usize) -> Result<Option<usize>> {
        let document = Document::from_content(&node(self.space, id)?.content)?;
        let Some(canvas) = self
            .draft
            .filter(|(editor, _)| *editor == id)
            .map(|(_, canvas)| canvas)
            .or(document.canvas.as_ref())
        else {
            return Ok(None);
        };
        let Some(terminal) = canvas
            .elements
            .iter()
            .find(|element| target.selects(element))
        else {
            return Ok(None);
        };
        if depth == 0 && matches!(target, Target::Export) {
            self.delivery = terminal.delivery.unwrap_or_default();
        }
        let key = (id, terminal.id);
        if let Some(result) = self.results.get(&key) {
            return Ok(*result);
        }
        let elements = canvas
            .elements
            .iter()
            .map(|element| (element.id, element))
            .collect();
        let inputs = canvas.resolved_editor_inputs();
        let result = self.resolve(id, canvas, &elements, &inputs, terminal.id, depth)?;
        if matches!(target, Target::Export)
            && let Some(asset) = document.generated
            && let Some(index) = result
            && let Step::Source(RenderSource::Generator(generator)) = &self.steps[index]
            && asset.name == generator.name()
            && AssetStore::open(self.root, self.db, false)
                .and_then(|store| store.editor_dimensions(&asset))
                .is_ok_and(|size| size == [generator.frame.width, generator.frame.height])
        {
            let legacy = self.push(Step::Source(RenderSource::Asset(asset)))?;
            self.results.insert(key, legacy);
            return Ok(legacy);
        }
        Ok(result)
    }

    fn resolve_edge(
        &mut self,
        editor_id: Uuid,
        canvas: &scheme::Document,
        elements: &HashMap<Uuid, &scheme::Element>,
        inputs: &HashMap<(Uuid, ImageInput), (Uuid, Option<&SourcePort>)>,
        (from, source_port): (Uuid, Option<&SourcePort>),
        depth: usize,
    ) -> Result<Option<usize>> {
        if depth >= 128 {
            return Err(Error::Limit);
        }
        match source_port {
            Some(SourcePort::MediaA | SourcePort::MediaB) => Ok(None),
            Some(SourcePort::Channel(channel)) => {
                let Some(edge) = inputs.get(&(from, ImageInput::Image)) else {
                    return Ok(None);
                };
                let Some(source) =
                    self.resolve_edge(editor_id, canvas, elements, inputs, *edge, depth + 1)?
                else {
                    return Ok(None);
                };
                let settings = elements.get(&from);
                self.push(Step::Channel {
                    source,
                    channel: *channel,
                    chroma: channel
                        .is_chroma()
                        .then(|| settings.and_then(|item| item.chroma).unwrap_or_default()),
                    premultiplied_alpha: *channel != ColorChannel::A
                        && settings.is_some_and(|item| item.premultiplied_alpha == Some(true)),
                })
            }
            Some(SourcePort::Mask | SourcePort::Depth) => {
                let output = if source_port == Some(&SourcePort::Mask) {
                    ComponentOutput::Mask
                } else {
                    ComponentOutput::Depth
                };
                let Some(element) = elements.get(&from) else {
                    return Ok(None);
                };
                let Some(settings) = &element.component else {
                    return Ok(None);
                };
                let Some(edge) = inputs.get(&(from, ImageInput::Image)) else {
                    return Ok(None);
                };
                let Some(source) =
                    self.resolve_edge(editor_id, canvas, elements, inputs, *edge, depth + 1)?
                else {
                    return Ok(None);
                };
                let depth_map = inputs
                    .get(&(from, ImageInput::Depth))
                    .map(|edge| {
                        self.resolve_edge(editor_id, canvas, elements, inputs, *edge, depth + 1)
                    })
                    .transpose()?
                    .flatten();
                self.component(source, depth_map, settings, output)
            }
            Some(SourcePort::Layer(pass)) => {
                let Some((slicer_input, _)) = inputs.get(&(from, ImageInput::Image)) else {
                    return Ok(None);
                };
                if let Some(source) =
                    self.resolve(editor_id, canvas, elements, inputs, *slicer_input, depth)?
                    && let Step::Source(RenderSource::Asset(asset)) = &self.steps[source]
                    && asset.format == AssetFormat::Exr
                {
                    return self.push(Step::Source(RenderSource::ExrPass {
                        asset: asset.clone(),
                        pass: pass.clone(),
                    }));
                }
                Ok(None)
            }
            _ => self.resolve(editor_id, canvas, elements, inputs, from, depth),
        }
    }

    fn component(
        &mut self,
        source: usize,
        depth: Option<usize>,
        settings: &ComponentSettings,
        output: ComponentOutput,
    ) -> Result<Option<usize>> {
        if let ComponentSettings::SelectObject { prompt, points, .. } = settings
            && prompt.trim().is_empty()
            && !points.iter().any(|point| point.include)
        {
            return Ok(None);
        }
        self.push(Step::Component {
            source,
            depth,
            settings: settings.clone(),
            output,
            version: settings.model().installation().1,
        })
    }

    fn resolve(
        &mut self,
        editor_id: Uuid,
        canvas: &scheme::Document,
        elements: &HashMap<Uuid, &scheme::Element>,
        inputs: &HashMap<(Uuid, ImageInput), (Uuid, Option<&SourcePort>)>,
        id: Uuid,
        depth: usize,
    ) -> Result<Option<usize>> {
        if depth >= 128 {
            return Err(Error::Limit);
        }
        let key = (editor_id, id);
        if let Some(result) = self.results.get(&key) {
            return Ok(*result);
        }
        let Some(element) = elements.get(&id) else {
            return Ok(None);
        };
        let input = |resolver: &mut Self, port| {
            let Some(edge) = inputs.get(&(id, port)) else {
                return Ok(None);
            };
            resolver.resolve_edge(editor_id, canvas, elements, inputs, *edge, depth + 1)
        };
        if let Some((editor, preview, port)) = self.input_preview
            && editor == editor_id
            && preview == id
        {
            if port == ImageInput::Depth && element.kind == ShapeKind::Parallax {
                return self.resolve_edge(
                    editor_id,
                    canvas,
                    elements,
                    inputs,
                    (id, Some(&SourcePort::Depth)),
                    depth,
                );
            }
            return input(self, port);
        }
        let result = match element.kind {
            ShapeKind::Import => self.linked_input(editor_id, depth)?,
            ShapeKind::Frame => self.push(Step::Source(RenderSource::Generator(Generator {
                frame: element
                    .frame
                    .ok_or(Error::Invalid("Missing Frame settings"))?,
                background: None,
            })))?,
            ShapeKind::Background => {
                if let Some(frame) = self.frame(editor_id, canvas, depth)? {
                    self.push(Step::Source(RenderSource::Generator(Generator {
                        frame,
                        background: element.background.clone(),
                    })))?
                } else {
                    None
                }
            }
            ShapeKind::Transform => {
                if let (Some(source), Some(settings)) =
                    (input(self, ImageInput::Image)?, element.transform)
                {
                    self.push(Step::Transform { source, settings })?
                } else {
                    None
                }
            }
            ShapeKind::Crop => {
                if let (Some(source), Some(settings)) =
                    (input(self, ImageInput::Image)?, element.crop)
                {
                    self.push(Step::Crop { source, settings })?
                } else {
                    None
                }
            }
            ShapeKind::EditorText => {
                if let (Some(frame), Some(settings)) =
                    (self.frame(editor_id, canvas, depth)?, &element.editor_text)
                {
                    self.push(Step::Source(RenderSource::Text {
                        frame,
                        settings: settings.clone(),
                    }))?
                } else {
                    None
                }
            }
            ShapeKind::Corrector => {
                if let (Some(source), Some(settings)) =
                    (input(self, ImageInput::Image)?, element.corrector)
                {
                    let show_scopes = self.scope_node == Some(key);
                    let reference = if show_scopes || settings.uses_reference() {
                        input(self, ImageInput::Reference)?
                    } else {
                        None
                    };
                    if show_scopes || settings.active(reference.is_some()) {
                        self.push(Step::Corrector {
                            source,
                            reference,
                            settings: Box::new(settings),
                        })?
                    } else {
                        Some(source)
                    }
                } else {
                    None
                }
            }
            ShapeKind::Merge => {
                if let Some(background) = input(self, ImageInput::Background)? {
                    if let (Some(foreground), Some(settings)) =
                        (input(self, ImageInput::Foreground)?, element.merge)
                    {
                        let mask = input(self, ImageInput::Mask)?;
                        self.push(Step::Merge {
                            background,
                            foreground,
                            mask,
                            settings,
                        })?
                    } else {
                        Some(background)
                    }
                } else {
                    None
                }
            }
            ShapeKind::Curves => {
                let source = input(self, ImageInput::Image)?;
                if let Some(source) = source
                    && let Some(operation) =
                        element.curves.as_ref().and_then(editor::Curves::operation)
                {
                    self.push(Step::Curves { source, operation })?
                } else {
                    source
                }
            }
            ShapeKind::Contrast => {
                let input = input(self, ImageInput::Image)?;
                if let Some(input) = input
                    && let Some(next) = element.contrast.filter(|settings| settings.active())
                {
                    let (source, mut operations) = match &self.steps[input] {
                        Step::Contrast { source, operations } => (*source, operations.clone()),
                        _ => (input, Vec::new()),
                    };
                    // Consecutive Contrast nodes share a float pass so clipping happens at the selected node.
                    operations.push(next);
                    self.push(Step::Contrast { source, operations })?
                } else {
                    input
                }
            }
            ShapeKind::Blur => {
                let source = input(self, ImageInput::Image)?;
                if let Some(source) = source
                    && let Some(settings) = element.blur.filter(|settings| settings.active())
                {
                    self.push(Step::Blur { source, settings })?
                } else {
                    source
                }
            }
            ShapeKind::Lens => {
                let source = input(self, ImageInput::Image)?;
                if let Some(source) = source
                    && let Some(settings) = element.lens.filter(|settings| settings.active())
                {
                    self.push(Step::Lens { source, settings })?
                } else {
                    source
                }
            }
            ShapeKind::ShapeMask => {
                if let (Some(frame), Some(settings)) =
                    (self.frame(editor_id, canvas, depth)?, &element.shape_mask)
                {
                    self.push(Step::Source(RenderSource::ShapeMask {
                        frame,
                        settings: settings.clone(),
                    }))?
                } else {
                    None
                }
            }
            ShapeKind::Channels => {
                let source = input(self, ImageInput::Image)?;
                if let Some(source) = source
                    && let Some(settings) =
                        element.channels.filter(|settings| !settings.is_identity())
                {
                    self.push(Step::Channels { source, settings })?
                } else {
                    source
                }
            }
            ShapeKind::Invert => match input(self, ImageInput::Image)? {
                Some(source) => self.push(Step::Invert { source })?,
                None => None,
            },
            ShapeKind::InverseMatrix => {
                if let (Some(luma), Some(blue), Some(red), Some(operation)) = (
                    input(self, ImageInput::Luma)?,
                    input(self, ImageInput::BlueDifference)?,
                    input(self, ImageInput::RedDifference)?,
                    element.inverse_matrix,
                ) {
                    let alpha = input(self, ImageInput::Alpha)?;
                    if alpha.is_none() && inputs.contains_key(&(id, ImageInput::Alpha)) {
                        None
                    } else {
                        let frame = self.dimensions(luma)?;
                        for channel in [Some(blue), Some(red), alpha].into_iter().flatten() {
                            if self.dimensions(channel)? != frame {
                                return Err(Error::Invalid(
                                    "Inverse Matrix inputs must have the same dimensions",
                                ));
                            }
                        }
                        self.push(Step::InverseMatrix {
                            luma,
                            blue,
                            red,
                            alpha,
                            operation,
                        })?
                    }
                } else {
                    None
                }
            }
            ShapeKind::AutoMask | ShapeKind::SelectObject | ShapeKind::Parallax => {
                if let (Some(source), Some(settings)) =
                    (input(self, ImageInput::Image)?, &element.component)
                {
                    let depth = input(self, ImageInput::Depth)?;
                    self.component(source, depth, settings, ComponentOutput::Image)?
                } else {
                    None
                }
            }
            ShapeKind::RawDevelop => {
                let source = input(self, ImageInput::Image)?;
                if let (Some(source), Some(settings)) = (source, element.raw_develop)
                    && let Step::Source(RenderSource::Asset(asset)) = &self.steps[source]
                    && asset.format == AssetFormat::Raw
                {
                    self.push(Step::Source(RenderSource::Raw {
                        asset: asset.clone(),
                        settings,
                    }))?
                } else {
                    None
                }
            }
            ShapeKind::TonalAdjustment
            | ShapeKind::ChromaticAdjustment
            | ShapeKind::StatisticalAdjustment => {
                if let (Some(source), Some(settings)) =
                    (input(self, ImageInput::Image)?, element.grade)
                {
                    let controls = inputs
                        .get(&(id, ImageInput::Controls))
                        .and_then(|(id, _)| elements.get(id))
                        .and_then(|source| source.controls)
                        .unwrap_or_default();
                    let mode = match element.kind {
                        ShapeKind::TonalAdjustment => GradeMode::Tonal,
                        ShapeKind::ChromaticAdjustment => GradeMode::Chromatic,
                        _ => GradeMode::Statistical,
                    };
                    let reference = if mode == GradeMode::Statistical {
                        input(self, ImageInput::Reference)?
                    } else {
                        None
                    };
                    self.push(Step::Grade {
                        source,
                        reference,
                        settings,
                        mode,
                        controls,
                    })?
                } else {
                    None
                }
            }
            ShapeKind::View => match input(self, ImageInput::Image)? {
                Some(source) => Some(source),
                None if !inputs.contains_key(&(id, ImageInput::Image)) => {
                    input(self, ImageInput::Reference)?
                }
                None => None,
            },
            ShapeKind::Export => input(self, ImageInput::Image)?,
            kind if kind.is_scope() => input(self, ImageInput::Image)?,
            _ => None,
        };
        self.results.insert(key, result);
        Ok(result)
    }
}

fn component_pixels(
    source: RgbaImage,
    depth: Option<RgbaImage>,
    settings: &ComponentSettings,
    output: ComponentOutput,
) -> Result<RgbaImage> {
    let mask = match depth {
        Some(depth) => {
            let depth = image::DynamicImage::ImageRgba8(depth).into_luma8();
            image::imageops::resize(
                &depth,
                source.width(),
                source.height(),
                image::imageops::FilterType::Triangle,
            )
        }
        None => components::mask(&source, settings)?,
    };
    match (output, settings) {
        (ComponentOutput::Mask | ComponentOutput::Depth, _) => Ok(components::mask_image(&mask)),
        (ComponentOutput::Image, ComponentSettings::Parallax { strength, x, y }) => {
            Ok(components::displace(source, &mask, *strength, *x, *y))
        }
        _ => Ok(components::cutout(source, &mask)),
    }
}

pub(in crate::project) fn output_asset(
    db: &Connection,
    root: &Dir,
    space: &Space,
    id: Uuid,
) -> Result<Option<AssetRef>> {
    let Some(plan) = Plan::resolve(db, root, space, id, Target::Export, None)? else {
        return Ok(None);
    };
    if plan.delivery == PipelineDelivery::Auto
        && let Some((source, transforms)) = plan.linear()
    {
        if transforms.is_empty()
            && let RenderSource::Asset(asset) = source
        {
            return Ok(Some(asset.clone()));
        }
        if !transforms.is_empty()
            && !source.is_float()
            && !matches!(source, RenderSource::Text { .. })
        {
            let version = render_key(source, &transforms)?;
            validate_transforms(&transforms)?;
            return cache_pipeline_image(
                db,
                root,
                version,
                "Transform.png",
                AssetFormat::Png,
                || plan.render(db, root),
            )
            .map(Some);
        }
    }
    let version = if plan
        .steps
        .iter()
        .any(|step| matches!(step, Step::Source(RenderSource::Text { .. })))
    {
        render_version(&encode(&(
            "editor-text-v1",
            plan.output,
            plan.delivery,
            &plan.steps,
            editor::font_revision(),
        ))?)
    } else {
        render_version(&encode(&(
            "editor-composite-v2",
            plan.output,
            plan.delivery,
            &plan.steps,
        ))?)
    };
    let name = match &plan.steps[plan.output] {
        Step::Source(RenderSource::Generator(generator)) => generator.name(),
        Step::Source(RenderSource::Text { .. }) => "Text.png",
        Step::Source(RenderSource::Raw { .. }) => "RAW Develop.png",
        Step::Source(RenderSource::ExrPass { .. }) => "EXR Slicer.png",
        Step::Grade { .. } => "Color Adjustment.png",
        Step::Source(RenderSource::ShapeMask { settings, .. }) => settings.name(),
        Step::Transform { .. } => "Transform.png",
        Step::Corrector { .. } => "Corrector.png",
        Step::Curves { .. } => "Curves.png",
        Step::Contrast { .. } => "Contrast.png",
        Step::Blur { .. } => "Blur.png",
        Step::Lens { .. } => "Lens.png",
        Step::Invert { .. } => "Invert.png",
        Step::Channels { .. } | Step::Channel { .. } => "Channels.png",
        Step::InverseMatrix { .. } => "Inverse Matrix.png",
        Step::Component { output, .. } => match output {
            ComponentOutput::Mask => "Mask.png",
            ComponentOutput::Depth => "Depth map.png",
            ComponentOutput::Image => "Component output.png",
        },
        _ => "Merge.png",
    };
    let format = plan.delivery.format();
    let name = Path::new(name).with_extension(format.suffix());
    cache_pipeline_image(db, root, version, &name.to_string_lossy(), format, || {
        plan.render_delivery(db, root)
    })
    .map(Some)
}

pub(in crate::project) fn first_pipeline_asset(
    db: &Connection,
    source: &Node,
) -> Result<Option<AssetRef>> {
    let mut statement = db.prepare(ASSET_METADATA_QUERY)?;
    for item in gallery(source)?.items {
        let asset = gallery_asset(&mut statement, &item)?;
        if editor::accepts_format(asset.format) {
            return Ok(Some(asset));
        }
    }
    Ok(None)
}

impl Project {
    pub fn run_pipeline_batch(
        &mut self,
        id: Uuid,
        operation_id: Uuid,
        base_revision: i64,
    ) -> Result<i64> {
        let _worker = components::BatchWorker::keep_until_end();
        let (space, head, _) = self.read_data_head()?;
        if head != base_revision {
            return Err(Error::StaleRevision { current: head });
        }
        let source = editor_input(&space, id)
            .ok_or(Error::Invalid("Connect a Gallery or an image to Pipeline"))?;
        let inputs = match &source.content {
            Content::Asset { asset } if editor::accepts_format(asset.format) => vec![asset.clone()],
            content if crate::reference_monitor::is_monitor(content) => {
                crate::reference_monitor::asset(content)?
                    .into_iter()
                    .collect()
            }
            Content::Portal { type_id, .. } if type_id == GALLERY => {
                let collection = gallery(source)?;
                let mut statement = self.connection.prepare(ASSET_METADATA_QUERY)?;
                let mut assets = Vec::new();
                for item in collection.items {
                    let asset = gallery_asset(&mut statement, &item)?;
                    if editor::accepts_format(asset.format) {
                        assets.push(asset);
                    }
                }
                assets
            }
            Content::Portal { type_id, .. } if type_id == editor::TYPE_ID => {
                output_asset(&self.connection, &self.root, &space, source.id)?
                    .into_iter()
                    .collect()
            }
            _ => Vec::new(),
        };
        if inputs.is_empty() || inputs.len() > 1000 {
            return Err(Error::Invalid(
                "Connect between 1 and 1000 JPG, PNG, RAW or OpenEXR images",
            ));
        }
        let mut output = Vec::with_capacity(inputs.len());
        for asset in inputs {
            let plan = Plan::resolve(
                &self.connection,
                &self.root,
                &space,
                id,
                Target::Export,
                Some(asset.clone()),
            )?
            .ok_or(Error::Invalid("Connect the processing chain to Export"))?;
            let rendered = if plan.delivery == PipelineDelivery::Auto
                && let Some((RenderSource::Asset(input), transforms)) = plan.linear()
                && transforms.is_empty()
            {
                input.clone()
            } else {
                let filename = Path::new(&asset.name)
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .unwrap_or("Image");
                let format = plan.delivery.format();
                let name = format!(
                    "{}.{}",
                    filename.chars().take(200).collect::<String>(),
                    format.suffix()
                );
                let version = render_version(&encode(&(
                    "pipeline-batch-v2",
                    &name,
                    plan.output,
                    plan.delivery,
                    &plan.steps,
                    editor::font_revision(),
                ))?);
                cache_pipeline_image(&self.connection, &self.root, version, &name, format, || {
                    plan.render_delivery(&self.connection, &self.root)
                })?
            };
            output.push(GalleryItem {
                asset_id: rendered.asset_id,
                version_id: rendered.version_id,
            });
        }
        self.apply(EditRequest {
            operation_id,
            base_revision,
            change: Change::SetPipelineBatch { id, items: output },
        })
    }

    pub fn editor_curves_input(
        &self,
        target: Uuid,
        curves: Uuid,
        color_space: CurveColorSpace,
        at: Option<[f32; 2]>,
    ) -> Result<Option<CurveInput>> {
        let (space, _, _) = self.read_data_head()?;
        let Some(plan) = Plan::resolve(
            &self.connection,
            &self.root,
            &space,
            target,
            Target::CurvesInput(curves),
            None,
        )?
        else {
            return Ok(None);
        };
        if at.is_some_and(|at| at.iter().any(|value| !(0. ..=1.).contains(value))) {
            return Err(Error::Invalid("Invalid point on the Curves input"));
        }
        let image = plan.pixels(&self.connection, &self.root, None)?;
        if let Some([u, v]) = at {
            let [x, y] = [
                (u * image.width() as f32) as u32,
                (v * image.height() as f32) as u32,
            ];
            let pixel = image.get_pixel(x.min(image.width() - 1), y.min(image.height() - 1));
            return Ok(Some(CurveInput::Sample {
                values: color_space.sample(pixel.0),
            }));
        }
        let preview = encode_image_preview(DynamicImage::ImageRgba8(image))?;
        let crate::AssetPreview::Image { png } = preview else {
            return Err(Error::AssetUnavailable);
        };
        Ok(Some(CurveInput::Image { png }))
    }

    pub fn editor_corrector_scopes(
        &self,
        target: Uuid,
        corrector: Uuid,
    ) -> Result<Option<CorrectorScopes>> {
        let (space, _, _) = self.read_data_head()?;
        let Some(plan) = Plan::resolve(
            &self.connection,
            &self.root,
            &space,
            target,
            Target::Corrector(corrector),
            None,
        )?
        else {
            return Ok(None);
        };
        let mut scopes = CorrectorScopes::default();
        plan.pixels(&self.connection, &self.root, Some(&mut scopes))?;
        Ok(Some(scopes))
    }

    pub fn export_editor_canvas_image(
        &self,
        target: Uuid,
        view: Uuid,
        destination: &Path,
    ) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        let plan = Plan::resolve(
            &self.connection,
            &self.root,
            &space,
            target,
            Target::View(view),
            None,
        )?
        .ok_or(Error::AssetUnavailable)?;
        if let Some((RenderSource::Asset(asset), transforms)) = plan.linear()
            && transforms.is_empty()
            && asset.format == AssetFormat::Png
        {
            return AssetStore::open(&self.root, &self.connection, false)?
                .export(asset, destination);
        }
        let png = plan.render(&self.connection, &self.root)?;
        crate::assets::publish_export(destination, |output| {
            output.write_all(&png)?;
            Ok(())
        })
    }

    pub fn export_pipeline_scope_pixels(
        &self,
        target: Uuid,
        scope: Uuid,
        destination: &Path,
        sample_mode: editor::ScopeSample,
    ) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        let plan = Plan::resolve(
            &self.connection,
            &self.root,
            &space,
            target,
            Target::Scope(scope),
            None,
        )?
        .ok_or(Error::AssetUnavailable)?;
        if let Some((RenderSource::Asset(asset), transforms)) = plan.linear()
            && transforms.is_empty()
        {
            return AssetStore::open(&self.root, &self.connection, false)?.export_scope_pixels(
                asset,
                destination,
                sample_mode,
            );
        }
        let image = plan.working(&self.connection, &self.root, plan.output, None)?;
        crate::assets::publish_export(destination, |output| {
            Rc::unwrap_or_clone(image).write_sample(output, sample_mode)
        })
    }

    pub fn export_editor_canvas_preview(
        directory: &Path,
        project_id: Uuid,
        target: Uuid,
        preview: editor::PreviewTarget,
        draft: &scheme::Document,
        destination: &Path,
        preview_edge: Option<u32>,
    ) -> Result<Option<Frame>> {
        draft.validate_editor_canvas()?;
        let (metadata, manifest) = read_project_manifest(directory, Some(project_id))?;
        let db_path = metadata.join("workspace.sqlite");
        check_file(&db_path)?;
        let db = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        db.busy_timeout(Duration::from_secs(2))?;
        db.execute_batch("PRAGMA trusted_schema=OFF;")?;
        let application: i32 = db.pragma_query_value(None, "application_id", |row| row.get(0))?;
        if application != 0x464F5247 {
            return Err(Error::Corrupt("Database does not belong to Forge"));
        }
        let schema: u32 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if schema != SCHEMA {
            return Err(Error::UnsupportedSchema(schema));
        }
        let root = Dir::open_ambient_dir(directory, ambient_authority())?;
        let tx = db.unchecked_transaction()?;
        let revision =
            tx.query_row("SELECT revision FROM head WHERE id=1", [], |row| row.get(0))?;
        let space = read_snapshot(&tx, manifest.project_id, revision)?;
        let space = resolved_space(&space);
        let mut plan = Plan::resolve_with_draft(
            &tx,
            &root,
            &space,
            target,
            match preview {
                editor::PreviewTarget::Scope(id, _) => Target::Scope(id),
                editor::PreviewTarget::View(id) => Target::View(id),
                editor::PreviewTarget::Input(id, port) => Target::Input(id, port),
            },
            None,
            Some(draft),
        )?
        .ok_or(Error::AssetUnavailable)?;
        tx.commit()?;
        preview::start_project(project_id, directory);
        if let editor::PreviewTarget::Scope(_, mode) = preview
            && mode != editor::ScopeSample::Display
        {
            if let Some((RenderSource::Asset(asset), transforms)) = plan.linear()
                && transforms.is_empty()
            {
                AssetStore::open(&root, &db, false)?.export_scope_pixels(
                    asset,
                    destination,
                    mode,
                )?;
            } else {
                let image = plan.working(&db, &root, plan.output, None)?;
                crate::assets::publish_export(destination, |output| {
                    Rc::unwrap_or_clone(image).write_sample(output, mode)
                })?;
            }
            return Ok(None);
        }
        let edge = preview_edge.unwrap_or(preview::DRAFT_EDGE);
        let scale = preview::scale(
            &db,
            &root,
            &plan.steps,
            edge.clamp(128, preview::DISPLAY_EDGE),
        )?;
        plan.preview_scale = Some(scale);
        plan.preview_keys = Some(preview::stage_keys(&plan.steps, scale, None)?);
        if matches!(preview, editor::PreviewTarget::Scope(_, _)) {
            let image = plan.working(&db, &root, plan.output, None)?;
            crate::assets::publish_export(destination, |output| {
                Rc::unwrap_or_clone(image).write_scope(output)
            })?;
            return Ok(None);
        }
        let png = plan.render(&db, &root)?;
        crate::assets::publish_export(destination, |output| {
            output.write_all(&png)?;
            Ok(())
        })?;
        Ok(plan.input_frame)
    }
}
