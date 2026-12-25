use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::Path,
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    ChecklistCompletion, Content, Error, Position, Result, Viewport,
    assets::{open_source, source_name},
};

pub(crate) const TYPE_ID: &str = "forge.scheme";
const FILE_FORMAT: &str = "forge-scheme";
const VERSION: u32 = 1;
const MAX_PAYLOAD: usize = 512 * 1024;
const MAX_FILE: usize = 1024 * 1024;
const MAX_ELEMENTS: usize = 500;
const MAX_CONNECTIONS: usize = 1_000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShapeKind {
    Rectangle,
    Ellipse,
    Diamond,
    Text,
    Line,
    Note,
    Checklist,
    Asset,
    Arrow,
    Import,
    Export,
    View,
    Crop,
    Vectorscope,
    Histogram,
    RgbParade,
    Waveform,
    Wavelength,
    FalseColor,
    StopZone,
    Zebra,
    FrequencySpectrum,
    Spectrogram,
    AudioWaveform,
    Oscilloscope,
    Background,
    Frame,
    Transform,
    Merge,
    EditorText,
    Corrector,
    Curves,
    Contrast,
    Blur,
    Lens,
    ShapeMask,
    Channels,
    InverseMatrix,
    Invert,
    TonalAdjustment,
    ChromaticAdjustment,
    StatisticalAdjustment,
    ProcessingControls,
    RawDevelop,
    AutoMask,
    SelectObject,
    Parallax,
    ExrSlicer,
    Junction,
}

impl ShapeKind {
    fn component_model(self) -> Option<crate::editor::ComponentModel> {
        use crate::editor::ComponentModel;
        match self {
            Self::AutoMask => Some(ComponentModel::BiRefNetV2),
            Self::SelectObject => Some(ComponentModel::Sam3),
            Self::Parallax => Some(ComponentModel::Parallax),
            _ => None,
        }
    }

    fn is_audio_scope(self) -> bool {
        matches!(
            self,
            Self::FrequencySpectrum | Self::Spectrogram | Self::AudioWaveform | Self::Oscilloscope
        )
    }
    fn is_exposure_scope(self) -> bool {
        matches!(self, Self::FalseColor | Self::StopZone | Self::Zebra)
    }

    pub(crate) fn is_scope(self) -> bool {
        self.is_exposure_scope()
            || matches!(
                self,
                Self::Vectorscope
                    | Self::Histogram
                    | Self::RgbParade
                    | Self::Waveform
                    | Self::Wavelength
            )
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ArrowKind {
    Straight,
    Bezier,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Arrow {
    pub kind: ArrowKind,
    pub points: Vec<Position>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Task {
    pub id: Uuid,
    pub label: String,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completion: Option<ChecklistCompletion>,
    #[serde(default, rename = "groupId", skip_serializing_if = "Option::is_none")]
    pub group_id: Option<Uuid>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Element {
    pub id: Uuid,
    pub kind: ShapeKind,
    pub position: Position,
    pub width: u32,
    pub height: u32,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<crate::AssetRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<crate::model::SpaceColor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub angle: Option<u16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<Task>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(
        default,
        rename = "checklistGroups",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub checklist_groups: Vec<crate::ChecklistGroup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrow: Option<Arrow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<crate::editor::Background>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<crate::editor::Frame>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transform: Option<crate::editor::Transform>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crop: Option<crate::editor::Crop>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge: Option<crate::editor::Merge>,
    #[serde(
        default,
        rename = "editorText",
        skip_serializing_if = "Option::is_none"
    )]
    pub editor_text: Option<crate::editor::Text>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrector: Option<crate::editor::Corrector>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curves: Option<crate::editor::Curves>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contrast: Option<crate::editor::Contrast>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blur: Option<crate::editor::Blur>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lens: Option<crate::editor::Lens>,
    #[serde(default, rename = "shapeMask", skip_serializing_if = "Option::is_none")]
    pub shape_mask: Option<crate::editor::ShapeMask>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channels: Option<crate::editor::Channels>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chroma: Option<crate::editor::ChromaRepresentation>,
    #[serde(
        default,
        rename = "premultipliedAlpha",
        skip_serializing_if = "Option::is_none"
    )]
    pub premultiplied_alpha: Option<bool>,
    #[serde(
        default,
        rename = "inverseMatrix",
        skip_serializing_if = "Option::is_none"
    )]
    pub inverse_matrix: Option<crate::editor::InverseMatrix>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grade: Option<crate::editor::Grade>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controls: Option<crate::editor::ProcessingControls>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exposure: Option<serde_json::Value>,
    #[serde(
        default,
        rename = "rawDevelop",
        skip_serializing_if = "Option::is_none"
    )]
    pub raw_develop: Option<crate::editor::RawDevelop>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery: Option<crate::editor::PipelineDelivery>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component: Option<crate::editor::ComponentSettings>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Route {
    Straight,
    Orthogonal,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connection {
    pub id: Uuid,
    pub from: Uuid,
    pub to: Uuid,
    pub route: Route,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_port: Option<SourcePort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_port: Option<ImageInput>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImageInput {
    Image,
    Reference,
    Background,
    Foreground,
    Mask,
    Depth,
    Controls,
    Audio,
    Luma,
    BlueDifference,
    RedDifference,
    Alpha,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SourcePort {
    Text,
    Image,
    Controls,
    MediaA,
    MediaB,
    Layer(String),
    Channel(crate::editor::ColorChannel),
    Mask,
    Depth,
    Routed,
}

const IMAGE_TYPE: u8 = 1;
const MEDIA_TYPE: u8 = 2;
const CONTROLS_TYPE: u8 = 4;

fn editor_port_types(kind: ShapeKind, input: ImageInput) -> u8 {
    match input {
        ImageInput::Audio => MEDIA_TYPE,
        ImageInput::Controls => CONTROLS_TYPE,
        ImageInput::Image | ImageInput::Reference if kind == ShapeKind::View || kind.is_scope() => {
            IMAGE_TYPE | MEDIA_TYPE
        }
        _ => IMAGE_TYPE,
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Document {
    pub elements: Vec<Element>,
    pub lines: Vec<Connection>,
    pub viewport: Viewport,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<crate::model::Group>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphData {
    pub source_revision: String,
    pub elements: Vec<Element>,
    pub lines: Vec<Connection>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<crate::model::Group>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Portable {
    format: String,
    schema_version: u32,
    document: Document,
}

#[derive(Debug, Serialize)]
pub struct InputFile {
    pub name: String,
    pub document: Document,
}

fn plain_text(value: &str, limit: usize) -> bool {
    value.len() <= limit
        && !value
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
}

impl Document {
    pub(crate) fn payload(content: &Content) -> Result<&str> {
        match content {
            Content::Portal {
                type_id,
                schema_version: VERSION,
                payload,
                ..
            } if type_id == TYPE_ID => Ok(payload),
            _ => Err(Error::Invalid("That object is not a supported Schematic")),
        }
    }

    pub(crate) fn decode(payload: &str) -> Result<Self> {
        if payload.len() > MAX_PAYLOAD {
            return Err(Error::Link(
                "SCHEME_LIMIT",
                "The Schematic exceeds the 512 KiB Plain limit",
            ));
        }
        let document: Self = serde_json::from_str(payload)
            .map_err(|_| Error::Link("SCHEME_INVALID", "Invalid Schematic document"))?;
        document.validate()?;
        Ok(document)
    }

    fn validate(&self) -> Result<()> {
        self.validate_canvas(false)
    }

    pub(crate) fn validate_editor_canvas(&self) -> Result<()> {
        if serde_json::to_vec(self)?.len() > MAX_PAYLOAD {
            return Err(Error::Link(
                "EDITOR_GRAPH",
                "The Editor canvas exceeds 512 KiB",
            ));
        }
        self.validate_canvas(true)
    }

    fn validate_canvas(&self, editor: bool) -> Result<()> {
        if self.elements.len() + self.groups.len() > MAX_ELEMENTS
            || self.lines.len() > MAX_CONNECTIONS
        {
            return Err(Error::Link(
                "SCHEME_LIMIT",
                "A Schematic supports up to 500 elements and 1,000 connections",
            ));
        }
        self.viewport.validate()?;
        let mut ids = HashSet::new();
        let mut endpoints = HashSet::new();
        let mut image_ports = HashSet::new();
        for element in &self.elements {
            if (element.kind == ShapeKind::Asset) != element.asset.is_some() {
                return Err(Error::Invalid("Invalid Schematic file reference"));
            }
            if let Some(asset) = &element.asset {
                asset.validate()?;
            }
            if let Some(grade) = element.grade {
                grade.validate()?;
            }
            if let Some(raw) = element.raw_develop {
                raw.validate()?;
            }
            if let Some(component) = &element.component {
                component.validate()?;
            }
            if element.exposure.as_ref().is_some_and(|settings| {
                !element.kind.is_exposure_scope()
                    || !settings.is_object()
                    || settings.to_string().len() > 16 * 1024
            }) {
                return Err(Error::Invalid("Invalid exposure monitor settings"));
            }
            let singleton = matches!(
                element.kind,
                ShapeKind::Import | ShapeKind::Export | ShapeKind::Frame
            );
            let image_node = singleton
                || element.kind.component_model().is_some()
                || element.kind.is_scope()
                || element.kind.is_audio_scope()
                || matches!(
                    element.kind,
                    ShapeKind::View
                        | ShapeKind::Crop
                        | ShapeKind::Background
                        | ShapeKind::Transform
                        | ShapeKind::Merge
                        | ShapeKind::EditorText
                        | ShapeKind::Corrector
                        | ShapeKind::Curves
                        | ShapeKind::Contrast
                        | ShapeKind::Blur
                        | ShapeKind::Lens
                        | ShapeKind::ShapeMask
                        | ShapeKind::Channels
                        | ShapeKind::InverseMatrix
                        | ShapeKind::Invert
                        | ShapeKind::TonalAdjustment
                        | ShapeKind::ChromaticAdjustment
                        | ShapeKind::StatisticalAdjustment
                        | ShapeKind::ProcessingControls
                        | ShapeKind::RawDevelop
                        | ShapeKind::ExrSlicer
                        | ShapeKind::Junction
                );
            if (editor && element.kind != ShapeKind::Note && !image_node)
                || (image_node
                    && ((!editor && element.kind != ShapeKind::Junction)
                        || !element.text.is_empty()
                        || element.angle.is_some()))
                || (singleton && !image_ports.insert(element.kind))
                || (element.kind == ShapeKind::Background) != element.background.is_some()
                || (element.kind == ShapeKind::Frame) != element.frame.is_some()
                || (element.kind == ShapeKind::Transform) != element.transform.is_some()
                || (element.kind == ShapeKind::Crop) != element.crop.is_some()
                || (element.kind == ShapeKind::Merge) != element.merge.is_some()
                || (element.kind == ShapeKind::EditorText) != element.editor_text.is_some()
                || (element.kind == ShapeKind::Corrector) != element.corrector.is_some()
                || (element.kind == ShapeKind::Curves) != element.curves.is_some()
                || (element.kind == ShapeKind::Contrast) != element.contrast.is_some()
                || (element.kind == ShapeKind::Blur) != element.blur.is_some()
                || (element.kind == ShapeKind::Lens) != element.lens.is_some()
                || (element.kind == ShapeKind::ShapeMask) != element.shape_mask.is_some()
                || (element.kind == ShapeKind::Channels) != element.channels.is_some()
                || ((element.chroma.is_some() || element.premultiplied_alpha.is_some())
                    && element.kind != ShapeKind::Channels)
                || (element.kind == ShapeKind::InverseMatrix) != element.inverse_matrix.is_some()
                || matches!(
                    element.kind,
                    ShapeKind::TonalAdjustment
                        | ShapeKind::ChromaticAdjustment
                        | ShapeKind::StatisticalAdjustment
                ) != element.grade.is_some()
                || (element.kind == ShapeKind::ProcessingControls) != element.controls.is_some()
                || (element.kind == ShapeKind::RawDevelop) != element.raw_develop.is_some()
                || element.kind.component_model()
                    != element
                        .component
                        .as_ref()
                        .map(crate::editor::ComponentSettings::model)
                || (element.delivery.is_some() && element.kind != ShapeKind::Export)
            {
                return Err(Error::Link(
                    "EDITOR_GRAPH",
                    "Invalid Editor node or duplicate Import, Export, or Frame",
                ));
            }
            if let Some(frame) = element.frame {
                frame.validate()?;
            }
            if let Some(background) = &element.background {
                background.validate()?;
            }
            if let Some(transform) = element.transform {
                transform.validate()?;
            }
            if let Some(crop) = element.crop {
                crop.validate()?;
            }
            if let Some(merge) = element.merge {
                merge.validate()?;
            }
            if let Some(text) = &element.editor_text {
                text.validate()?;
            }
            if let Some(corrector) = element.corrector {
                corrector.validate()?;
            }
            if let Some(curves) = &element.curves {
                curves.validate()?;
            }
            if let Some(contrast) = element.contrast {
                contrast.validate()?;
            }
            if let Some(blur) = element.blur {
                blur.validate()?;
            }
            if let Some(lens) = element.lens {
                lens.validate()?;
            }
            if let Some(shape) = &element.shape_mask {
                shape.validate()?;
            }
            element.position.validate()?;
            let max_size = if element.kind == ShapeKind::Arrow {
                2_000_024
            } else {
                2048
            };
            if let Some(label) = &element.label {
                crate::model::validate_label(label)?;
            }
            let mut checklist_groups = HashSet::new();
            for group in &element.checklist_groups {
                crate::model::validate_label(&group.label)?;
                if group.id.is_nil() || !ids.insert(group.id) {
                    return Err(Error::Invalid(
                        "Duplicate or empty checklist group identity",
                    ));
                }
                checklist_groups.insert(group.id);
            }
            if element.id.is_nil()
                || !ids.insert(element.id)
                || !(16..=max_size).contains(&element.width)
                || !(16..=max_size).contains(&element.height)
                || !plain_text(
                    &element.text,
                    if matches!(element.kind, ShapeKind::Note | ShapeKind::Text) {
                        crate::model::MAX_NOTE_BYTES
                    } else {
                        4096
                    },
                )
                || element.angle.is_some_and(|angle| {
                    angle >= 360
                        || matches!(
                            element.kind,
                            ShapeKind::Note | ShapeKind::Checklist | ShapeKind::Arrow
                        )
                })
                || (element.kind == ShapeKind::Arrow) != element.arrow.is_some()
                || ((!element.items.is_empty() || !checklist_groups.is_empty())
                    && element.kind != ShapeKind::Checklist)
                || checklist_groups.len() > 20
                || element.items.len() > 100
                || element.items.iter().any(|task| {
                    task.id.is_nil()
                        || !ids.insert(task.id)
                        || !plain_text(&task.label, 4096)
                        || task
                            .group_id
                            .is_some_and(|id| !checklist_groups.contains(&id))
                        || task.completion.as_ref().is_some_and(|stamp| {
                            !task.done
                                || stamp.revision <= 0
                                || !crate::checklist::valid_utc(&stamp.occurred_at)
                        })
                })
            {
                return Err(Error::Link(
                    "SCHEME_INVALID",
                    "An element has an invalid identity, size, angle or label",
                ));
            }
            if !matches!(element.kind, ShapeKind::Line | ShapeKind::Arrow) {
                endpoints.insert(element.id);
            }
        }
        let element_ids: HashSet<_> = self.elements.iter().map(|element| element.id).collect();
        let mut grouped = HashSet::new();
        for group in &self.groups {
            if group.id.is_nil()
                || !ids.insert(group.id)
                || group
                    .members
                    .iter()
                    .any(|id| !element_ids.contains(id) || !grouped.insert(*id))
            {
                return Err(Error::Invalid("Invalid canvas group or membership"));
            }
            if let Some(label) = &group.label {
                crate::model::validate_label(label)?;
            }
            let frame = group
                .frame
                .ok_or(Error::Invalid("A canvas group requires a frame"))?;
            frame.position.validate()?;
            frame.size.validate()?;
            Position {
                x: frame.position.x + frame.size.width,
                y: frame.position.y + frame.size.height,
            }
            .validate()?;
        }
        for arrow in self
            .elements
            .iter()
            .filter_map(|element| element.arrow.as_ref())
        {
            let count = arrow.points.len();
            let valid_count = match arrow.kind {
                ArrowKind::Straight => count == 2,
                ArrowKind::Bezier => (4..=193).contains(&count) && (count - 1).is_multiple_of(3),
            };
            if !valid_count
                || arrow
                    .points
                    .iter()
                    .any(|point| !(0.0..=1.0).contains(&point.x) || !(0.0..=1.0).contains(&point.y))
                || [arrow.from, arrow.to]
                    .into_iter()
                    .flatten()
                    .any(|id| !endpoints.contains(&id))
            {
                return Err(Error::Link(
                    "SCHEME_INVALID",
                    "An arrow has invalid points or endpoints",
                ));
            }
        }
        let mut pairs = HashSet::new();
        let mut image_inputs = HashSet::new();
        let text_assets: HashSet<_> = self
            .elements
            .iter()
            .filter_map(|element| {
                element
                    .asset
                    .as_ref()
                    .filter(|asset| {
                        matches!(
                            asset.format,
                            crate::AssetFormat::Txt | crate::AssetFormat::Md
                        )
                    })
                    .map(|_| element.id)
            })
            .collect();
        let kinds: HashMap<_, _> = self
            .elements
            .iter()
            .map(|element| (element.id, element.kind))
            .collect();
        let mut outgoing: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        let mut incoming: HashMap<Uuid, usize> = HashMap::new();
        for line in &self.lines {
            let pair = (line.from.min(line.to), line.from.max(line.to));
            if line.id.is_nil()
                || !ids.insert(line.id)
                || line.from == line.to
                || !endpoints.contains(&line.from)
                || !endpoints.contains(&line.to)
                || (!editor && !pairs.insert(pair))
                || !plain_text(&line.text, 4096)
            {
                return Err(Error::Link(
                    "SCHEME_INVALID",
                    "A connection has an invalid identity, endpoint or label",
                ));
            }
            if editor {
                let input = line.target_port.unwrap_or(ImageInput::Image);
                let junction = kinds[&line.to] == ShapeKind::Junction;
                let compatible = match kinds[&line.to] {
                    kind if kind.is_scope() => input == ImageInput::Image,
                    ShapeKind::Merge => matches!(
                        input,
                        ImageInput::Background | ImageInput::Foreground | ImageInput::Mask
                    ),
                    ShapeKind::InverseMatrix => matches!(
                        input,
                        ImageInput::Luma
                            | ImageInput::BlueDifference
                            | ImageInput::RedDifference
                            | ImageInput::Alpha
                    ),
                    kind if kind.is_audio_scope() => input == ImageInput::Audio,
                    ShapeKind::View => matches!(input, ImageInput::Image | ImageInput::Reference),
                    ShapeKind::Parallax => matches!(input, ImageInput::Image | ImageInput::Depth),
                    ShapeKind::AutoMask | ShapeKind::SelectObject => input == ImageInput::Image,
                    ShapeKind::Export
                    | ShapeKind::Crop
                    | ShapeKind::Transform
                    | ShapeKind::Curves
                    | ShapeKind::Contrast
                    | ShapeKind::Blur
                    | ShapeKind::Lens
                    | ShapeKind::Channels
                    | ShapeKind::Invert
                    | ShapeKind::RawDevelop
                    | ShapeKind::ExrSlicer
                    | ShapeKind::Junction => input == ImageInput::Image,
                    ShapeKind::TonalAdjustment | ShapeKind::ChromaticAdjustment => {
                        matches!(input, ImageInput::Image | ImageInput::Controls)
                    }
                    ShapeKind::StatisticalAdjustment => matches!(
                        input,
                        ImageInput::Image | ImageInput::Controls | ImageInput::Reference
                    ),
                    ShapeKind::Corrector => {
                        matches!(input, ImageInput::Image | ImageInput::Reference)
                    }
                    _ => false,
                };
                let compatible_source = match &line.source_port {
                    Some(SourcePort::Controls) => {
                        kinds[&line.from] == ShapeKind::ProcessingControls
                            && (junction || input == ImageInput::Controls)
                    }
                    Some(SourcePort::Layer(id)) => {
                        kinds[&line.from] == ShapeKind::ExrSlicer
                            && (junction
                                || editor_port_types(kinds[&line.to], input) & IMAGE_TYPE != 0)
                            && id.len() == 64
                            && id.bytes().all(|byte| byte.is_ascii_hexdigit())
                    }
                    Some(SourcePort::Channel(_)) => {
                        kinds[&line.from] == ShapeKind::Channels
                            && (junction
                                || editor_port_types(kinds[&line.to], input) & IMAGE_TYPE != 0)
                    }
                    Some(SourcePort::Mask | SourcePort::Depth) => {
                        let matches_kind = match line.source_port {
                            Some(SourcePort::Mask) => matches!(
                                kinds[&line.from],
                                ShapeKind::AutoMask | ShapeKind::SelectObject
                            ),
                            _ => kinds[&line.from] == ShapeKind::Parallax,
                        };
                        matches_kind
                            && (junction
                                || editor_port_types(kinds[&line.to], input) & IMAGE_TYPE != 0)
                    }
                    Some(SourcePort::Image) => {
                        (junction || editor_port_types(kinds[&line.to], input) & IMAGE_TYPE != 0)
                            && matches!(
                                kinds[&line.from],
                                ShapeKind::Import
                                    | ShapeKind::View
                                    | ShapeKind::Crop
                                    | ShapeKind::Background
                                    | ShapeKind::Frame
                                    | ShapeKind::Transform
                                    | ShapeKind::Merge
                                    | ShapeKind::EditorText
                                    | ShapeKind::Corrector
                                    | ShapeKind::Curves
                                    | ShapeKind::Contrast
                                    | ShapeKind::Blur
                                    | ShapeKind::Lens
                                    | ShapeKind::ShapeMask
                                    | ShapeKind::Channels
                                    | ShapeKind::InverseMatrix
                                    | ShapeKind::Invert
                                    | ShapeKind::TonalAdjustment
                                    | ShapeKind::ChromaticAdjustment
                                    | ShapeKind::StatisticalAdjustment
                                    | ShapeKind::RawDevelop
                                    | ShapeKind::AutoMask
                                    | ShapeKind::SelectObject
                                    | ShapeKind::Parallax
                            )
                    }
                    Some(SourcePort::MediaA | SourcePort::MediaB) => {
                        kinds[&line.from] == ShapeKind::Import
                            && (junction
                                || editor_port_types(kinds[&line.to], input) & MEDIA_TYPE != 0)
                    }
                    Some(SourcePort::Routed) => kinds[&line.from] == ShapeKind::Junction,
                    _ => false,
                };
                if !compatible_source || !compatible || !line.text.is_empty() {
                    return Err(Error::Link(
                        "EDITOR_GRAPH",
                        "Connect compatible image ports",
                    ));
                }
                if !image_inputs.insert((line.to, input)) {
                    return Err(Error::Link(
                        "EDITOR_GRAPH",
                        "Each image port accepts one connection",
                    ));
                }
            } else {
                let from = kinds[&line.from];
                let to = kinds[&line.to];
                let compatible = match line.source_port {
                    None => {
                        !matches!(from, ShapeKind::Junction | ShapeKind::Asset)
                            && !matches!(to, ShapeKind::Junction | ShapeKind::Asset)
                    }
                    Some(SourcePort::Text) => {
                        (matches!(
                            from,
                            ShapeKind::Note | ShapeKind::Text | ShapeKind::Checklist
                        ) || text_assets.contains(&line.from))
                            && matches!(to, ShapeKind::Note | ShapeKind::Text | ShapeKind::Junction)
                    }
                    Some(SourcePort::Routed) => {
                        from == ShapeKind::Junction
                            && matches!(to, ShapeKind::Note | ShapeKind::Text | ShapeKind::Junction)
                    }
                    _ => false,
                };
                if !compatible || line.target_port.is_some() {
                    return Err(Error::Link(
                        "SCHEME_INVALID",
                        "Incompatible Schematic ports",
                    ));
                }
            }
            if line.source_port.is_some() {
                let count = incoming.entry(line.to).or_default();
                *count += 1;
                if !editor && kinds[&line.to] == ShapeKind::Junction && *count > 1 {
                    return Err(Error::Link(
                        "SCHEME_INVALID",
                        "A Junction accepts one text input",
                    ));
                }
                if !editor && *count > 8 {
                    return Err(Error::Link(
                        "SCHEME_INVALID",
                        "A Note accepts up to eight text inputs",
                    ));
                }
                incoming.entry(line.from).or_default();
                outgoing.entry(line.from).or_default().push(line.to);
            }
        }
        let mut ready: Vec<_> = incoming
            .iter()
            .filter_map(|(id, count)| (*count == 0).then_some(*id))
            .collect();
        let mut visited = 0;
        while let Some(id) = ready.pop() {
            visited += 1;
            for target in outgoing.get(&id).into_iter().flatten() {
                if let Some(count) = incoming.get_mut(target) {
                    *count -= 1;
                    if *count == 0 {
                        ready.push(*target);
                    }
                }
            }
        }
        if visited != incoming.len() {
            return Err(Error::Link(
                "SCHEME_INVALID",
                "Canvas links cannot form a cycle",
            ));
        }
        if editor {
            self.validate_routes(&kinds)?;
        }
        Ok(())
    }

    fn editor_inputs_raw(&self) -> HashMap<(Uuid, ImageInput), (Uuid, Option<&SourcePort>)> {
        self.lines
            .iter()
            .map(|line| {
                (
                    (line.to, line.target_port.unwrap_or(ImageInput::Image)),
                    (line.from, line.source_port.as_ref()),
                )
            })
            .collect()
    }

    fn junction_origin<'a>(
        inputs: &HashMap<(Uuid, ImageInput), (Uuid, Option<&'a SourcePort>)>,
        mut id: Uuid,
    ) -> (Uuid, Option<(Uuid, Option<&'a SourcePort>)>) {
        for _ in 0..inputs.len() {
            match inputs.get(&(id, ImageInput::Image)) {
                Some((parent, Some(SourcePort::Routed))) => id = *parent,
                Some(source) => return (id, Some(*source)),
                None => break,
            }
        }
        (id, None)
    }

    fn validate_routes(&self, kinds: &HashMap<Uuid, ShapeKind>) -> Result<()> {
        let inputs = self.editor_inputs_raw();
        let mut dangling = HashMap::new();
        for line in &self.lines {
            if line.source_port != Some(SourcePort::Routed)
                || kinds[&line.to] == ShapeKind::Junction
            {
                continue;
            }
            let (root, source) = Self::junction_origin(&inputs, line.from);
            let accepted = editor_port_types(
                kinds[&line.to],
                line.target_port.unwrap_or(ImageInput::Image),
            );
            let valid = if let Some((_, port)) = source {
                let source_type = match port {
                    Some(SourcePort::Controls) => CONTROLS_TYPE,
                    Some(SourcePort::MediaA | SourcePort::MediaB) => MEDIA_TYPE,
                    _ => IMAGE_TYPE,
                };
                accepted & source_type != 0
            } else {
                let possible = dangling.entry(root).or_insert(accepted);
                *possible &= accepted;
                *possible != 0
            };
            if !valid {
                return Err(Error::Link(
                    "EDITOR_GRAPH",
                    "Connect ports of the same type through Junction",
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn resolved_editor_inputs(
        &self,
    ) -> HashMap<(Uuid, ImageInput), (Uuid, Option<&SourcePort>)> {
        let inputs = self.editor_inputs_raw();
        inputs
            .iter()
            .filter_map(|(target, &(id, port))| {
                if port == Some(&SourcePort::Routed) {
                    Self::junction_origin(&inputs, id)
                        .1
                        .map(|source| (*target, source))
                } else {
                    Some((*target, (id, port)))
                }
            })
            .collect()
    }

    fn encode(&self) -> Result<String> {
        self.validate()?;
        let payload = serde_json::to_string(self)?;
        if payload.len() > MAX_PAYLOAD {
            return Err(Error::Link(
                "SCHEME_LIMIT",
                "The Schematic exceeds the 512 KiB Plain limit",
            ));
        }
        Ok(payload)
    }

    pub(crate) fn edit(
        mut self,
        content: &mut Content,
        stamp: Option<&ChecklistCompletion>,
    ) -> Result<()> {
        let previous = Self::decode(Self::payload(content)?)?;
        let tasks: HashMap<_, _> = previous
            .elements
            .iter()
            .flat_map(|element| &element.items)
            .map(|task| (task.id, task))
            .collect();
        for item in self
            .elements
            .iter_mut()
            .flat_map(|element| &mut element.items)
        {
            item.completion = match tasks.get(&item.id) {
                Some(task) if item.done && task.done => task.completion.clone(),
                Some(_) if item.done => stamp.cloned(),
                _ => None,
            };
        }
        self.store(content)
    }

    pub(crate) fn store(self, content: &mut Content) -> Result<()> {
        Self::payload(content)?;
        let Content::Portal { payload, .. } = content else {
            unreachable!()
        };
        *payload = self.encode()?;
        Ok(())
    }

    pub(crate) fn copy_elements(content: &mut Content) -> Result<()> {
        if let Ok(payload) = Self::payload(content) {
            let mut copy = Self::decode(payload)?;
            let ids: HashMap<_, _> = copy
                .elements
                .iter_mut()
                .map(|element| {
                    let old = element.id;
                    element.id = Uuid::new_v4();
                    (old, element.id)
                })
                .collect();
            for element in &mut copy.elements {
                let groups: HashMap<_, _> = element
                    .checklist_groups
                    .iter_mut()
                    .map(|group| {
                        let old = group.id;
                        group.id = Uuid::new_v4();
                        (old, group.id)
                    })
                    .collect();
                for task in &mut element.items {
                    task.id = Uuid::new_v4();
                    task.completion = None;
                    task.group_id = task.group_id.map(|id| groups[&id]);
                }
                if let Some(arrow) = &mut element.arrow {
                    arrow.from = arrow.from.map(|id| ids[&id]);
                    arrow.to = arrow.to.map(|id| ids[&id]);
                }
            }
            for line in &mut copy.lines {
                line.id = Uuid::new_v4();
                line.from = ids[&line.from];
                line.to = ids[&line.to];
            }
            for group in &mut copy.groups {
                group.id = Uuid::new_v4();
                for id in &mut group.members {
                    *id = ids[id];
                }
            }
            copy.store(content)?;
        }
        Ok(())
    }

    pub(crate) fn text(&self) -> String {
        self.elements
            .iter()
            .map(|item| item.text.as_str())
            .chain(self.lines.iter().map(|item| item.text.as_str()))
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    }

    pub(crate) fn graph(self) -> Result<GraphData> {
        let graph = if self.groups.is_empty() {
            serde_json::to_string(&(&self.elements, &self.lines))?
        } else {
            serde_json::to_string(&(&self.elements, &self.lines, &self.groups))?
        };
        Ok(GraphData {
            source_revision: crate::intelligent::sha(&graph),
            elements: self.elements,
            lines: self.lines,
            groups: self.groups,
        })
    }

    pub(crate) fn portable(self) -> Result<Vec<u8>> {
        let export = Portable {
            format: FILE_FORMAT.into(),
            schema_version: VERSION,
            document: self,
        };
        Ok(serde_json::to_vec(&export)?)
    }
}

pub fn read_input(path: &Path) -> Result<InputFile> {
    if !path
        .extension()
        .and_then(|part| part.to_str())
        .is_some_and(|part| part.eq_ignore_ascii_case("json"))
    {
        return Err(Error::Invalid("Choose a Schematic JSON file"));
    }
    let name = source_name(path)?;
    let mut bytes = Vec::new();
    open_source(path)?
        .take(MAX_FILE as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE {
        return Err(Error::Link(
            "SCHEME_LIMIT",
            "Schematic JSON input is limited to 1 MiB",
        ));
    }
    Ok(InputFile {
        name,
        document: decode_file(&bytes)?,
    })
}

fn decode_file(bytes: &[u8]) -> Result<Document> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Header {
        format: String,
        schema_version: u32,
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let invalid = || Error::Link("SCHEME_INVALID", "Invalid Schematic JSON file");
    let header: Header = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if header.format != FILE_FORMAT {
        return Err(invalid());
    }
    if header.schema_version != VERSION {
        return Err(Error::Link(
            "SCHEME_VERSION_UNSUPPORTED",
            "Unsupported Schematic schema version",
        ));
    }
    let portable: Portable = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    portable.document.encode()?;
    Ok(portable.document)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn example() -> Document {
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        Document {
            groups: Vec::new(),
            elements: [
                (first, ShapeKind::Rectangle, "План"),
                (second, ShapeKind::Ellipse, "Light"),
            ]
            .into_iter()
            .map(|(id, kind, text)| Element {
                id,
                kind,
                position: Position { x: 36.25, y: -6.5 },
                width: 146,
                height: 76,
                text: text.into(),
                asset: None,
                color: None,
                angle: None,
                items: Vec::new(),
                label: None,
                checklist_groups: Vec::new(),
                arrow: None,
                background: None,
                frame: None,
                transform: None,
                crop: None,
                merge: None,
                editor_text: None,
                corrector: None,
                curves: None,
                contrast: None,
                blur: None,
                lens: None,
                shape_mask: None,
                channels: None,
                chroma: None,
                premultiplied_alpha: None,
                inverse_matrix: None,
                grade: None,
                controls: None,
                raw_develop: None,
                component: None,
                exposure: None,
                delivery: None,
            })
            .collect(),
            lines: vec![Connection {
                id: Uuid::new_v4(),
                from: first,
                to: second,
                route: Route::Orthogonal,
                text: "Key".into(),
                source_port: None,
                target_port: None,
            }],
            viewport: Viewport {
                x: -2.0,
                y: 8.0,
                zoom: 0.75,
            },
        }
    }

    #[test]
    fn portable_round_trip_preserves_graph_camera_and_labels() {
        let document = example();
        assert_eq!(document.text(), "План\nLight\nKey");
        let bytes = document.clone().portable().unwrap();
        assert_eq!(decode_file(&bytes).unwrap(), document);
        let with_bom = [b"\xef\xbb\xbf".as_slice(), &bytes].concat();
        assert_eq!(decode_file(&with_bom).unwrap(), document);

        let mut content = Content::Portal {
            plain_id: Uuid::new_v4(),
            type_id: TYPE_ID.into(),
            schema_version: VERSION,
            payload: document.encode().unwrap(),
        };
        Document::copy_elements(&mut content).unwrap();
        let copy = Document::decode(Document::payload(&content).unwrap()).unwrap();
        assert_ne!(copy.elements[0].id, document.elements[0].id);
        assert_ne!(copy.lines[0].id, document.lines[0].id);
        assert_eq!(copy.lines[0].from, copy.elements[0].id);
        assert_eq!(copy.lines[0].to, copy.elements[1].id);
        assert_eq!(copy.text(), document.text());
    }

    #[test]
    fn malformed_version_geometry_and_connections_are_rejected() {
        let document = example();
        let mut envelope =
            json!({ "format": FILE_FORMAT, "schemaVersion": 2, "document": document });
        let read = |value: &serde_json::Value| {
            decode_file(&serde_json::to_vec(value).unwrap())
                .unwrap_err()
                .code()
        };
        assert_eq!(read(&envelope), "SCHEME_VERSION_UNSUPPORTED");
        envelope["schemaVersion"] = json!(1);
        envelope["document"]["elements"][0]["url"] = json!("https://example.invalid");
        assert_eq!(read(&envelope), "SCHEME_INVALID");

        let mut malformed = document.clone();
        malformed.lines[0].to = Uuid::new_v4();
        assert_eq!(malformed.encode().unwrap_err().code(), "SCHEME_INVALID");
        malformed.lines[0].to = malformed.elements[1].id;
        malformed.elements[1].kind = ShapeKind::Line;
        assert_eq!(malformed.encode().unwrap_err().code(), "SCHEME_INVALID");
        let mut repeated = document.lines[0].clone();
        repeated.id = Uuid::new_v4();
        std::mem::swap(&mut repeated.from, &mut repeated.to);
        malformed = document.clone();
        malformed.lines.push(repeated);
        assert_eq!(malformed.encode().unwrap_err().code(), "SCHEME_INVALID");
        malformed = document;
        malformed.elements[0].width = 0;
        assert_eq!(malformed.encode().unwrap_err().code(), "SCHEME_INVALID");
    }
}
