use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    AssetRef, DataLink, Error, GalleryItem, LinkPort, Result,
    checklist::{CHECKLIST_TYPE, Checklist, ChecklistCompletion, ChecklistGroup, ChecklistItem},
    data_links::{self, Gallery},
    dataset::{self, Dataset},
    editor, intelligent, research, scheme, site,
};

const MAX_NODES: usize = 25_000;
const MAX_LABEL: usize = 240;
pub(crate) const MAX_NOTE_BYTES: usize = 256 * 1024;
const MAX_PLAIN_BYTES: usize = 1024 * 1024;
const MAX_COORDINATE: f64 = 1_000_000.0;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

impl Position {
    pub(crate) fn validate(self) -> Result<()> {
        for value in [self.x, self.y] {
            if !value.is_finite() || value.abs() > MAX_COORDINATE {
                return Err(Error::Invalid("Coordinates outside the Space bounds"));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Viewport {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

impl Default for Viewport {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            zoom: 1.0,
        }
    }
}

impl Viewport {
    pub(crate) fn validate(self) -> Result<()> {
        Position {
            x: self.x,
            y: self.y,
        }
        .validate()?;
        if !self.zoom.is_finite() || !(0.05..=8.0).contains(&self.zoom) {
            return Err(Error::Invalid("Zoom outside the supported range"));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NodeSize {
    pub width: f64,
    pub height: f64,
}

impl NodeSize {
    pub(crate) fn validate(self) -> Result<()> {
        if [self.width, self.height]
            .into_iter()
            .any(|value| !value.is_finite() || value <= 0.0)
        {
            return Err(Error::Invalid("Object size must be positive and finite"));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SpaceColor {
    Red,
    Amber,
    Green,
    Teal,
    Blue,
    Violet,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Node {
    pub id: Uuid,
    pub label: String,
    pub position: Position,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<NodeSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<SpaceColor>,
    pub content: Content,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Content {
    Note {
        text: String,
    },
    Asset {
        asset: AssetRef,
    },
    Portal {
        plain_id: Uuid,
        type_id: String,
        schema_version: u32,
        /// JSON source text for the registered Plain, retained verbatim if its definition is absent.
        payload: String,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Placement {
    pub id: Uuid,
    pub position: Position,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub id: Uuid,
    pub members: Vec<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<GroupFrame>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<SpaceColor>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GroupFrame {
    pub position: Position,
    pub size: NodeSize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GroupMembership {
    pub id: Uuid,
    pub members: Vec<Uuid>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Space {
    pub project_id: Uuid,
    pub title: String,
    pub nodes: Vec<Node>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<Group>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<DataLink>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Change {
    Add {
        node: Node,
    },
    Move {
        id: Uuid,
        position: Position,
    },
    MoveSelection {
        placements: Vec<Placement>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        previous_group_membership: Vec<GroupMembership>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        group_membership: Vec<GroupMembership>,
    },
    ResizeNode {
        id: Uuid,
        size: NodeSize,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        group_membership: Vec<GroupMembership>,
    },
    SetSpaceColor {
        id: Uuid,
        color: Option<SpaceColor>,
    },
    SetSpaceColors {
        ids: Vec<Uuid>,
        color: Option<SpaceColor>,
    },
    RenameProject {
        title: String,
    },
    RenameNode {
        id: Uuid,
        label: String,
    },
    EditNote {
        id: Uuid,
        text: String,
    },
    EditArrow {
        id: Uuid,
        position: Position,
        size: NodeSize,
        payload: String,
    },
    SetDirectoryFolder {
        id: Uuid,
        folder: Vec<String>,
    },
    SetDirectoryExclusion {
        id: Uuid,
        folder: Vec<String>,
        excluded: bool,
    },
    EditChecklist {
        id: Uuid,
        items: Vec<ChecklistItem>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        groups: Option<Vec<ChecklistGroup>>,
    },
    ImportDataset {
        id: Uuid,
        text: String,
        options: dataset::ImportOptions,
    },
    EditDatasetCell {
        id: Uuid,
        row_id: Uuid,
        column: usize,
        raw: String,
    },
    EditDataset {
        id: Uuid,
        edit: dataset::WorkbookEdit,
    },
    EditScheme {
        id: Uuid,
        document: scheme::Document,
    },
    EditWorkflow {
        id: Uuid,
        config: serde_json::Value,
    },
    EditTypingTrainer {
        id: Uuid,
        document: serde_json::Value,
    },
    EditTranslationTrainer {
        id: Uuid,
        document: serde_json::Value,
    },
    PublishWorkflow {
        id: Uuid,
        output: Vec<GalleryItem>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        archive: Option<GalleryItem>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        archive_name: Option<String>,
    },
    EditCalendar {
        id: Uuid,
        entries: Vec<crate::calendar::Entry>,
    },
    CompleteCalendarSchedule {
        id: Uuid,
        entry_id: Uuid,
        date: String,
        time: String,
    },
    EditLinkInspection {
        id: Uuid,
        report: crate::web_sources::Inspection,
    },
    EditSources {
        id: Uuid,
        links: Vec<crate::web_sources::Bookmark>,
    },
    EditSite {
        id: Uuid,
        site: site::Site,
    },
    EditCinema {
        id: Uuid,
        journal: crate::cinema::Journal,
    },
    EditResearch {
        id: Uuid,
        action: research::Action,
    },
    EditEditor {
        id: Uuid,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        selection: Option<editor::Selection>,
        graph: editor::Graph,
    },
    SetPipelineBatch {
        id: Uuid,
        items: Vec<GalleryItem>,
    },
    EditEditorCanvas {
        id: Uuid,
        document: scheme::Document,
    },
    SaveIntelligentResult {
        id: Uuid,
        result: intelligent::SavedResult,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dataset_target_id: Option<Uuid>,
    },
    EditGallery {
        id: Uuid,
        items: Vec<GalleryItem>,
    },
    SetPaletteColors {
        id: Uuid,
        colors: u8,
    },
    SetMetadataData {
        id: Uuid,
        detailed: bool,
    },
    BuildGraph {
        changes: Vec<Change>,
    },
    AddConnected {
        node: Node,
        id: Uuid,
        source: LinkPort,
        target: LinkPort,
    },
    Connect {
        id: Uuid,
        source: LinkPort,
        target: LinkPort,
    },
    Disconnect {
        id: Uuid,
    },
    #[serde(alias = "archiveNode")]
    DeleteNode {
        id: Uuid,
    },
    #[serde(alias = "archiveSelection")]
    DeleteSelection {
        ids: Vec<Uuid>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        group_membership: Vec<GroupMembership>,
    },
    GroupSelection {
        ids: Vec<Uuid>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<Uuid>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        frame: Option<GroupFrame>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        group_membership: Vec<GroupMembership>,
    },
    RenameGroup {
        id: Uuid,
        label: Option<String>,
    },
    ResizeGroup {
        id: Uuid,
        frame: GroupFrame,
        members: Vec<Uuid>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        group_membership: Vec<GroupMembership>,
    },
    Ungroup {
        id: Uuid,
    },
    Paste {
        nodes: Vec<Node>,
        groups: Vec<Group>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        links: Vec<DataLink>,
    },
    RestoreRevision {
        revision: i64,
    },
    SaveVersion,
    Undo,
    Redo,
}

pub(crate) fn validate_label(label: &str) -> Result<()> {
    if label.trim().is_empty()
        || label.chars().count() > MAX_LABEL
        || label.chars().any(char::is_control)
    {
        return Err(Error::Invalid(
            "A label must have 1–240 printable characters",
        ));
    }
    Ok(())
}

impl Space {
    pub(crate) fn remove_retired_links(&mut self) {
        // Keep old portal payloads in snapshots, but discard links to ports that no longer exist.
        let retired: HashSet<_> = self.nodes.iter().filter_map(|node| {
            matches!(&node.content, Content::Portal { type_id, .. } if type_id == "forge.semantic-deidentification")
                .then_some(node.id)
        }).collect();
        let editors: HashSet<_> = self
            .nodes
            .iter()
            .filter_map(|node| {
                matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. }
                if type_id == crate::workflow::EDITOR)
                .then_some(node.id)
            })
            .collect();
        let unsupported: HashSet<_> = self
            .nodes
            .iter()
            .filter_map(|node| match &node.content {
                Content::Asset { asset } if !crate::workflow::editor_format(asset.format) => {
                    Some(node.id)
                }
                Content::Portal { type_id, .. } if type_id != crate::data_links::JUNCTION => {
                    Some(node.id)
                }
                _ => None,
            })
            .collect();
        let signal_targets: HashSet<_> = self
            .nodes
            .iter()
            .filter_map(|node| match &node.content {
                Content::Portal {
                    type_id,
                    schema_version: 1,
                    ..
                } if crate::workflow::accepts_signal(type_id) => Some(node.id),
                _ => None,
            })
            .collect();
        let savers: HashSet<_> = self
            .nodes
            .iter()
            .filter_map(|node| {
                matches!(&node.content, Content::Portal { type_id, schema_version: 1, .. }
                    if type_id == crate::workflow::SAVER)
                .then_some(node.id)
            })
            .collect();
        let mut connected_signals = HashSet::new();
        self.links.retain(|link| {
            if retired.contains(&link.source.node_id) || retired.contains(&link.target.node_id) {
                return false;
            }
            if editors.contains(&link.target.node_id)
                && link.target.port_id == "files"
                && unsupported.contains(&link.source.node_id)
            {
                return false;
            }
            if link.data_type == crate::DataType::Signal
                && link.target.port_id == "trigger"
                && signal_targets.contains(&link.target.node_id)
            {
                // Keep the first wire in saved graphs from before Signal used one input.
                return connected_signals.insert(link.target.node_id);
            }
            !(link.data_type == crate::DataType::TextContent
                && link.target.port_id == "text"
                && savers.contains(&link.target.node_id))
        });
    }

    pub(crate) fn validate(&self) -> Result<()> {
        validate_label(&self.title)?;
        if self
            .nodes
            .iter()
            .filter(|node| {
                matches!(&node.content, Content::Portal {
            type_id, schema_version: 1, ..
        } if type_id == "forge.project-settings")
            })
            .nth(1)
            .is_some()
        {
            return Err(Error::Invalid("Project Settings already exists"));
        }
        if self.project_id.is_nil() || self.nodes.len() + self.groups.len() > MAX_NODES {
            return Err(Error::Invalid(
                "Invalid project identity or object limit exceeded",
            ));
        }
        let mut node_ids = HashMap::new();
        let mut plain_ids = HashMap::new();
        for node in &self.nodes {
            if node.id.is_nil() || node_ids.insert(node.id, ()).is_some() {
                return Err(Error::Invalid("Duplicate or empty object identity"));
            }
            validate_label(&node.label)?;
            node.position.validate()?;
            if let Some(size) = node.size {
                size.validate()?;
            }
            match &node.content {
                Content::Note { text } if text.len() > MAX_NOTE_BYTES => {
                    return Err(Error::Invalid("Note size limit exceeded"));
                }
                Content::Portal {
                    plain_id,
                    type_id,
                    schema_version,
                    payload,
                } => {
                    if plain_id.is_nil() || plain_ids.insert(*plain_id, ()).is_some() {
                        return Err(Error::Invalid("Each Plain must have exactly one Portal"));
                    }
                    let valid_type = !type_id.is_empty()
                        && type_id.len() <= 96
                        && type_id.bytes().all(|byte| {
                            byte.is_ascii_lowercase()
                                || byte.is_ascii_digit()
                                || b"-._".contains(&byte)
                        });
                    if !valid_type || *schema_version == 0 || payload.len() > MAX_PLAIN_BYTES {
                        return Err(Error::Invalid("Invalid Plain type, schema or payload"));
                    }
                    if type_id == CHECKLIST_TYPE && *schema_version == 1 {
                        Checklist::decode(payload)?;
                    } else if type_id == data_links::GALLERY && *schema_version == 1 {
                        Gallery::decode(payload)?;
                    } else if type_id == data_links::JUNCTION && *schema_version == 1 {
                        data_links::junction_type(&node.content)
                            .ok_or(Error::Invalid("Invalid Junction data type"))?;
                    } else if type_id == data_links::POOL && *schema_version == 1 {
                        serde_json::from_str::<Option<data_links::DataType>>(payload)
                            .map_err(|_| Error::Invalid("Invalid Pool data type"))?;
                    } else if type_id == crate::directory::DIRECTORY_TYPE && *schema_version == 1 {
                        crate::directory::Directory::decode(payload)?;
                    } else if type_id == dataset::TYPE_ID && *schema_version == 1 {
                        Dataset::decode(payload)?;
                    } else if type_id == scheme::TYPE_ID && *schema_version == 1 {
                        scheme::Document::decode(payload)?;
                    } else if crate::reference_monitor::is_monitor(&node.content) {
                        crate::reference_monitor::asset(&node.content)?;
                    } else if type_id == crate::typing_trainer::TYPE_ID && *schema_version == 1 {
                        crate::typing_trainer::Document::decode(payload)?;
                    } else if type_id == crate::translation_trainer::TYPE_ID && *schema_version == 1
                    {
                        crate::translation_trainer::Document::decode(payload)?;
                    } else if (crate::workflow::known(type_id) || type_id == crate::workflow::COLOR)
                        && *schema_version == 1
                    {
                        crate::workflow::Document::from_content(&node.content)?;
                    } else if type_id == crate::calendar::TYPE_ID && *schema_version == 1 {
                        crate::calendar::Calendar::decode(payload)?;
                    } else if type_id == crate::web_sources::INSPECTION && *schema_version == 1 {
                        crate::web_sources::Inspection::decode(payload)?;
                    } else if type_id == crate::web_sources::TYPE_ID && *schema_version == 1 {
                        crate::web_sources::Sources::decode(payload)?;
                    } else if type_id == site::TYPE_ID && *schema_version == 1 {
                        site::Site::decode(payload)?;
                    } else if type_id == crate::cinema::TYPE_ID && *schema_version == 1 {
                        crate::cinema::Journal::decode(payload)?;
                    } else if type_id == research::TYPE_ID && *schema_version == 1 {
                        research::Document::decode(payload)?;
                    } else if type_id == intelligent::TYPE_ID && *schema_version == 1 {
                        intelligent::Document::decode(payload)?;
                    } else if type_id == editor::TYPE_ID && *schema_version == 1 {
                        editor::Document::decode(payload)?;
                    } else if type_id == crate::git::TYPE_ID && *schema_version == 1 {
                        serde_json::from_str::<crate::git::Document>(payload)
                            .map_err(|_| Error::Invalid("Invalid Git Plain payload"))?;
                    } else if serde_json::from_str::<serde_json::Value>(payload).is_err() {
                        return Err(Error::Invalid("Invalid Plain payload"));
                    }
                }
                Content::Note { .. } => {}
                Content::Asset { asset } => asset.validate()?,
            }
        }
        let mut group_ids = HashSet::new();
        let mut grouped = HashSet::new();
        for group in &self.groups {
            if group.id.is_nil()
                || node_ids.contains_key(&group.id)
                || !group_ids.insert(group.id)
                || (group.frame.is_none() && group.members.len() < 2)
            {
                return Err(Error::Invalid("Invalid group identity or membership"));
            }
            if let Some(label) = &group.label {
                validate_label(label)?;
            }
            if let Some(frame) = group.frame {
                frame.position.validate()?;
                frame.size.validate()?;
                Position {
                    x: frame.position.x + frame.size.width,
                    y: frame.position.y + frame.size.height,
                }
                .validate()?;
            }
            for id in &group.members {
                if !node_ids.contains_key(id) || !grouped.insert(id) {
                    return Err(Error::Invalid(
                        "Objects must belong to at most one existing group",
                    ));
                }
            }
        }
        data_links::validate_links(&self.nodes, &self.links)
    }

    pub(crate) fn apply(
        &mut self,
        change: Change,
        checklist_stamp: Option<&ChecklistCompletion>,
    ) -> Result<()> {
        match change {
            Change::Add { mut node } => {
                Checklist::initialize(&mut node.content, false)?;
                self.nodes.push(node);
            }
            Change::Move { id, position } => {
                self.node_mut(id)?.position = position;
            }
            Change::MoveSelection {
                placements,
                previous_group_membership,
                group_membership,
            } => {
                if placements.is_empty() || placements.len() > self.nodes.len() + self.groups.len()
                {
                    return Err(Error::Invalid("Invalid object selection"));
                }
                let mut positions = HashMap::new();
                for placement in placements {
                    placement.position.validate()?;
                    if positions.insert(placement.id, placement.position).is_some() {
                        return Err(Error::Invalid("Object appears twice in the move"));
                    }
                }
                self.update_group_members(previous_group_membership)?;
                for group in &mut self.groups {
                    let Some(frame_position) = positions.remove(&group.id) else {
                        continue;
                    };
                    if !group.members.iter().all(|id| positions.contains_key(id)) {
                        return Err(Error::Invalid(
                            "Move the group frame and its contents together",
                        ));
                    }
                    if let Some(frame) = &mut group.frame {
                        frame.position = frame_position;
                    }
                }
                for node in &mut self.nodes {
                    if let Some(position) = positions.remove(&node.id) {
                        node.position = position;
                    }
                }
                if !positions.is_empty() {
                    return Err(Error::Invalid("Selection contains a missing object"));
                }
                self.update_group_members(group_membership)?;
            }
            Change::ResizeNode {
                id,
                size,
                group_membership,
            } => {
                size.validate()?;
                self.node_mut(id)?.size = Some(size);
                self.update_group_members(group_membership)?;
            }
            Change::SetSpaceColor { id, color } => self.set_colors(&[id], color)?,
            Change::SetSpaceColors { ids, color } => self.set_colors(&ids, color)?,
            Change::RenameProject { title } => self.title = title,
            Change::RenameNode { id, label } => self.node_mut(id)?.label = label,
            Change::EditNote { id, text } => match &mut self.node_mut(id)?.content {
                Content::Note { text: current } => *current = text,
                _ => return Err(Error::Invalid("That object is not a note")),
            },
            Change::EditArrow {
                id,
                position,
                size,
                payload,
            } => {
                let node = self.node_mut(id)?;
                let Content::Portal {
                    type_id,
                    schema_version: 1,
                    payload: previous,
                    ..
                } = &mut node.content
                else {
                    return Err(Error::Invalid("Choose an arrow"));
                };
                if type_id != "forge.space.arrow" {
                    return Err(Error::Invalid("Choose an arrow"));
                }
                #[derive(Deserialize)]
                struct Arrow {
                    kind: String,
                    points: Vec<Position>,
                }
                let arrow: Arrow = serde_json::from_str(&payload)
                    .map_err(|_| Error::Invalid("Invalid arrow geometry"))?;
                let count = arrow.points.len();
                let valid_count = match arrow.kind.as_str() {
                    "straight" => count == 2,
                    "bezier" => (4..=193).contains(&count) && (count - 1).is_multiple_of(3),
                    _ => false,
                };
                if !valid_count
                    || arrow
                        .points
                        .iter()
                        .any(|p| !(0.0..=1.0).contains(&p.x) || !(0.0..=1.0).contains(&p.y))
                {
                    return Err(Error::Invalid("Invalid arrow geometry"));
                }
                position.validate()?;
                size.validate()?;
                node.position = position;
                node.size = Some(size);
                *previous = payload;
            }
            Change::SetDirectoryFolder { id, folder } => {
                let content = &mut self.node_mut(id)?.content;
                let mut directory = crate::directory::Directory::from_content(content)?;
                directory.folder = folder;
                directory.store(content)?;
            }
            Change::SetDirectoryExclusion {
                id,
                folder,
                excluded,
            } => {
                let content = &mut self.node_mut(id)?.content;
                let mut directory = crate::directory::Directory::from_content(content)?;
                directory.set_excluded(folder, excluded)?;
                directory.store(content)?;
            }
            Change::EditChecklist { id, items, groups } => Checklist::edit(
                &mut self.node_mut(id)?.content,
                items,
                groups,
                checklist_stamp
                    .ok_or(Error::Invalid("Checklist edit requires a revision stamp"))?,
            )?,
            Change::EditGallery { id, items } => {
                data_links::set_gallery(self.node_mut(id)?, &Gallery { items })?
            }
            Change::SetPaletteColors { id, colors } => {
                crate::palette::set_colors(&mut self.node_mut(id)?.content, colors)?
            }
            Change::SetMetadataData { id, detailed } => {
                data_links::set_metadata_details(&mut self.node_mut(id)?.content, detailed)?;
            }
            Change::ImportDataset { id, text, options } => {
                Dataset::import(&mut self.node_mut(id)?.content, &text, &options)?
            }
            Change::EditDatasetCell {
                id,
                row_id,
                column,
                raw,
            } => Dataset::edit(&mut self.node_mut(id)?.content, row_id, column, raw)?,
            Change::EditDataset { id, edit } => {
                dataset::Workbook::edit(&mut self.node_mut(id)?.content, edit)?
            }
            Change::EditScheme { id, document } => {
                document.edit(&mut self.node_mut(id)?.content, checklist_stamp)?
            }
            Change::EditWorkflow { id, config } => crate::workflow::Document::update(
                &mut self.node_mut(id)?.content,
                Some(config),
                None,
                None,
                None,
            )?,
            Change::EditTypingTrainer { id, document } => {
                crate::typing_trainer::Document::update(&mut self.node_mut(id)?.content, document)?
            }
            Change::EditTranslationTrainer { id, document } => {
                crate::translation_trainer::Document::update(
                    &mut self.node_mut(id)?.content,
                    document,
                )?
            }
            Change::PublishWorkflow {
                id,
                output,
                archive,
                archive_name,
            } => crate::workflow::Document::update(
                &mut self.node_mut(id)?.content,
                None,
                Some(output),
                archive,
                archive_name,
            )?,
            Change::EditCalendar { id, entries } => {
                crate::calendar::Calendar::edit(&mut self.node_mut(id)?.content, entries)?
            }
            Change::CompleteCalendarSchedule {
                id,
                entry_id,
                date,
                time,
            } => {
                let stamp = checklist_stamp.ok_or(Error::Invalid(
                    "Calendar completion needs a project revision",
                ))?;
                crate::calendar::Calendar::complete_schedule(
                    &mut self.node_mut(id)?.content,
                    entry_id,
                    &date,
                    &time,
                    stamp,
                )?;
            }
            Change::EditLinkInspection { id, report } => report.store(self, id)?,
            Change::EditSources { id, links } => {
                crate::web_sources::Sources::edit(&mut self.node_mut(id)?.content, links)?
            }
            Change::EditSite { id, site } => site.store(&mut self.node_mut(id)?.content)?,
            Change::EditCinema { id, journal } => journal.store(&mut self.node_mut(id)?.content)?,
            Change::Connect { id, source, target } => {
                data_links::connect(&mut self.nodes, &mut self.links, id, source, target)?;
            }
            Change::Disconnect { id } => {
                let index = self
                    .links
                    .iter()
                    .position(|link| link.id == id)
                    .ok_or(Error::Link("LINK_ENDPOINT", "The link no longer exists"))?;
                self.links.remove(index);
            }
            Change::DeleteNode { id } => {
                self.delete(vec![id])?;
            }
            Change::DeleteSelection {
                ids,
                group_membership,
            } => {
                self.update_group_members(group_membership)?;
                self.delete(ids)?;
            }
            Change::GroupSelection {
                ids,
                id,
                frame,
                group_membership,
            } => {
                if frame.is_none() && ids.len() < 2 {
                    return Err(Error::Invalid("Select at least two objects to group"));
                }
                self.update_group_members(group_membership)?;
                self.groups.push(Group {
                    id: id.unwrap_or_else(Uuid::new_v4),
                    members: ids,
                    label: None,
                    frame,
                    color: None,
                });
            }
            Change::RenameGroup { id, label } => {
                self.group_mut(id)?.label = label;
            }
            Change::ResizeGroup {
                id,
                frame,
                members,
                group_membership,
            } => {
                self.update_group_members(group_membership)?;
                let group = self.group_mut(id)?;
                group.frame = Some(frame);
                group.members = members;
            }
            Change::Ungroup { id } => {
                let position = self
                    .groups
                    .iter()
                    .position(|group| group.id == id)
                    .ok_or(Error::Invalid("Group does not exist"))?;
                self.groups.remove(position);
            }
            Change::Paste {
                nodes,
                groups,
                links,
            } => {
                self.paste(nodes, groups, links)?;
            }
            Change::SaveIntelligentResult { id, result, .. } => {
                intelligent::Document::save(&mut self.node_mut(id)?.content, result)?;
            }
            Change::BuildGraph { .. }
            | Change::AddConnected { .. }
            | Change::EditResearch { .. }
            | Change::EditEditor { .. }
            | Change::EditEditorCanvas { .. }
            | Change::SetPipelineBatch { .. }
            | Change::RestoreRevision { .. }
            | Change::SaveVersion
            | Change::Undo
            | Change::Redo => {
                return Err(Error::Invalid(
                    "Revision changes must be resolved in storage",
                ));
            }
        }
        self.validate()
    }

    fn update_group_members(&mut self, updates: Vec<GroupMembership>) -> Result<()> {
        let mut seen = HashSet::new();
        for GroupMembership { id, members } in updates {
            if !seen.insert(id) {
                return Err(Error::Invalid("Group membership appears twice"));
            }
            self.group_mut(id)?.members = members;
        }
        Ok(())
    }

    pub(crate) fn node_mut(&mut self, id: Uuid) -> Result<&mut Node> {
        self.nodes
            .iter_mut()
            .find(|node| node.id == id)
            .ok_or(Error::Invalid("Object does not exist"))
    }

    fn set_colors(&mut self, ids: &[Uuid], color: Option<SpaceColor>) -> Result<()> {
        if ids.is_empty() || ids.len() > MAX_NODES {
            return Err(Error::Invalid("Select objects to color"));
        }
        let targets: HashSet<_> = ids.iter().copied().collect();
        let entries: Vec<_> = self
            .nodes
            .iter_mut()
            .map(|node| (node.id, &mut node.color))
            .chain(
                self.groups
                    .iter_mut()
                    .map(|group| (group.id, &mut group.color)),
            )
            .filter_map(|(id, color)| targets.contains(&id).then_some(color))
            .collect();
        if entries.len() != targets.len() {
            return Err(Error::Invalid("Object does not exist"));
        }
        for entry in entries {
            *entry = color;
        }
        Ok(())
    }

    fn group_mut(&mut self, id: Uuid) -> Result<&mut Group> {
        self.groups
            .iter_mut()
            .find(|group| group.id == id)
            .ok_or(Error::Invalid("Group does not exist"))
    }

    fn checked_selection(&self, ids: &[Uuid]) -> Result<HashSet<Uuid>> {
        let selection: HashSet<_> = ids.iter().copied().collect();
        if ids.is_empty()
            || selection.len() != ids.len()
            || self
                .nodes
                .iter()
                .map(|node| node.id)
                .chain(self.groups.iter().map(|group| group.id))
                .filter(|id| selection.contains(id))
                .count()
                != ids.len()
        {
            return Err(Error::Invalid("Invalid object selection"));
        }
        Ok(selection)
    }

    fn delete(&mut self, ids: Vec<Uuid>) -> Result<()> {
        let mut selected = self.checked_selection(&ids)?;
        self.groups.retain(|group| {
            if !selected.contains(&group.id) {
                return true;
            }
            selected.extend(group.members.iter().copied());
            false
        });
        self.nodes.retain(|node| !selected.contains(&node.id));
        self.links.retain(|link| {
            !selected.contains(&link.source.node_id) && !selected.contains(&link.target.node_id)
        });
        for group in &mut self.groups {
            group.members.retain(|id| !selected.contains(id));
        }
        self.groups
            .retain(|group| group.frame.is_some() || group.members.len() >= 2);
        Ok(())
    }

    fn paste(&mut self, nodes: Vec<Node>, groups: Vec<Group>, links: Vec<DataLink>) -> Result<()> {
        let count = nodes.len() + groups.len();
        if count == 0 || count + self.nodes.len() + self.groups.len() > MAX_NODES {
            return Err(Error::Invalid("Invalid paste size"));
        }
        let mut clipboard = Space {
            project_id: self.project_id,
            title: self.title.clone(),
            nodes,
            groups,
            links,
        };
        clipboard.remove_retired_links();
        clipboard.validate()?;
        let links: HashMap<_, _> = clipboard
            .links
            .iter()
            .map(|link| (link.id, Uuid::new_v4()))
            .collect();
        let mut identities = HashMap::new();
        for mut node in clipboard.nodes {
            let copy_id = Uuid::new_v4();
            identities.insert(node.id, copy_id);
            node.id = copy_id;
            if let Content::Portal { plain_id, .. } = &mut node.content {
                *plain_id = Uuid::new_v4();
            }
            Checklist::initialize(&mut node.content, true)?;
            Dataset::copy_worksheet_ids(&mut node.content, &links)?;
            scheme::Document::copy_elements(&mut node.content)?;
            crate::typing_trainer::Document::clear_copied_result(&mut node.content)?;
            crate::translation_trainer::Document::clear_copied_result(&mut node.content)?;
            self.nodes.push(node);
        }
        self.groups
            .extend(clipboard.groups.into_iter().map(|group| Group {
                id: Uuid::new_v4(),
                members: group.members.iter().map(|id| identities[id]).collect(),
                ..group
            }));
        self.links
            .extend(clipboard.links.into_iter().map(|mut link| {
                link.id = links[&link.id];
                link.source.node_id = identities[&link.source.node_id];
                link.target.node_id = identities[&link.target.node_id];
                link
            }));
        Ok(())
    }
}
