use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    Content, Error, Result, Space,
    checklist::{Checklist, ChecklistCompletion, ChecklistItem, valid_utc},
    data_links::DataType,
    model::validate_label,
};

pub(crate) const TYPE_ID: &str = "forge.calendar";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub id: Uuid,
    pub date: String,
    pub label: String,
    pub color: String,
    pub task: bool,
    #[serde(
        rename = "scheduleTime",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub schedule_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completion: Option<ChecklistCompletion>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Calendar {
    pub entries: Vec<Entry>,
}

impl Calendar {
    pub(crate) fn decode(payload: &str) -> Result<Self> {
        let calendar: Self =
            serde_json::from_str(payload).map_err(|_| Error::Invalid("Invalid Calendar"))?;
        calendar.validate()?;
        Ok(calendar)
    }

    fn validate(&self) -> Result<()> {
        if self.entries.len() > 500 {
            return Err(Error::Invalid("A Calendar supports up to 500 entries"));
        }
        let mut ids = HashSet::new();
        for entry in &self.entries {
            validate_label(&entry.label)?;
            if !entry.task && entry.schedule_time.is_none() && entry.done.is_some()
                || entry.completion.as_ref().is_some_and(|stamp| {
                    entry.done != Some(true)
                        || stamp.revision <= 0
                        || !valid_utc(&stamp.occurred_at)
                })
            {
                return Err(Error::Invalid("Invalid Calendar completion record"));
            }
            let bytes = entry.date.as_bytes();
            if entry.id.is_nil()
                || !ids.insert(entry.id)
                || bytes.len() != 10
                || bytes[4] != b'-'
                || bytes[7] != b'-'
                || !bytes
                    .iter()
                    .enumerate()
                    .all(|(i, digit)| [4, 7].contains(&i) || digit.is_ascii_digit())
                || !(1..=12).contains(&entry.date[5..7].parse::<u8>().unwrap_or(0))
                || !(1..=31).contains(&entry.date[8..10].parse::<u8>().unwrap_or(0))
                || !matches!(
                    entry.color.as_str(),
                    "red" | "amber" | "green" | "blue" | "violet"
                )
            {
                return Err(Error::Invalid("Invalid Calendar entry"));
            }
            if let Some(time) = &entry.schedule_time
                && (entry.task || !valid_schedule(&entry.date, time))
            {
                return Err(Error::Invalid(
                    "Choose a valid date and time for the schedule mark",
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn edit(content: &mut Content, mut entries: Vec<Entry>) -> Result<()> {
        let Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } = content
        else {
            return Err(Error::Invalid("Choose a Calendar"));
        };
        if type_id != TYPE_ID {
            return Err(Error::Invalid("Choose a Calendar"));
        }
        let previous: HashMap<_, _> = Self::decode(payload)?
            .entries
            .into_iter()
            .map(|entry| (entry.id, entry))
            .collect();
        for entry in &mut entries {
            let existing = previous.get(&entry.id).filter(|previous| {
                (entry.task && previous.task)
                    || (entry.schedule_time.is_some()
                        && entry.schedule_time == previous.schedule_time
                        && entry.date == previous.date)
            });
            entry.done = existing.and_then(|item| item.done);
            entry.completion = existing.and_then(|item| item.completion.clone());
        }
        Self { entries }.store(content)
    }

    pub(crate) fn complete_schedule(
        content: &mut Content,
        entry_id: Uuid,
        date: &str,
        time: &str,
        stamp: &ChecklistCompletion,
    ) -> Result<()> {
        let Content::Portal {
            type_id,
            schema_version: 1,
            payload,
            ..
        } = content
        else {
            return Err(Error::Invalid("Choose a Calendar"));
        };
        if type_id != TYPE_ID {
            return Err(Error::Invalid("Choose a Calendar"));
        }
        let mut calendar = Self::decode(payload)?;
        let entry = calendar
            .entries
            .iter_mut()
            .find(|entry| {
                entry.id == entry_id
                    && entry.date == date
                    && entry.schedule_time.as_deref() == Some(time)
            })
            .ok_or(Error::Invalid("The Calendar schedule mark changed"))?;
        if entry.done != Some(true) {
            entry.done = Some(true);
            entry.completion = Some(stamp.clone());
        }
        calendar.store(content)
    }

    pub(crate) fn entries_for_output(
        space: &Space,
        source: Uuid,
        payload: &str,
    ) -> Result<Vec<Entry>> {
        let mut calendar = Self::decode(payload)?;
        calendar.inherit_legacy_completion(space, source, &calendar.legacy_task_ids())?;
        Ok(calendar.entries)
    }

    fn legacy_task_ids(&self) -> HashSet<Uuid> {
        self.entries
            .iter()
            .filter(|entry| entry.task && entry.done.is_none())
            .map(|entry| entry.id)
            .collect()
    }

    fn inherit_legacy_completion(
        &mut self,
        space: &Space,
        source: Uuid,
        legacy_ids: &HashSet<Uuid>,
    ) -> Result<()> {
        let mut tasks: HashMap<_, _> = self
            .entries
            .iter_mut()
            .filter(|entry| entry.task && legacy_ids.contains(&entry.id))
            .map(|entry| (entry.id, entry))
            .collect();
        if tasks.is_empty() {
            return Ok(());
        }
        for link in crate::data_links::resolved_links(&space.nodes, &space.links)
            .iter()
            .filter(|link| {
                link.data_type == DataType::CalendarTasks && link.source.node_id == source
            })
        {
            for item in checklist(space, link.target.node_id)?.items {
                if item.done
                    && let Some(entry) = tasks.get_mut(&item.id)
                {
                    entry.done = Some(true);
                    if item.completion.as_ref().map(|stamp| stamp.revision)
                        > entry.completion.as_ref().map(|stamp| stamp.revision)
                    {
                        entry.completion = item.completion;
                    }
                }
            }
        }
        Ok(())
    }

    fn store(&self, content: &mut Content) -> Result<()> {
        self.validate()?;
        let Content::Portal { payload, .. } = content else {
            return Err(Error::Invalid("Choose a Calendar"));
        };
        *payload = serde_json::to_string(self)?;
        Ok(())
    }
}

fn valid_schedule(date: &str, time: &str) -> bool {
    let bytes = time.as_bytes();
    if bytes.len() != 5
        || bytes[2] != b':'
        || !bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 2 || byte.is_ascii_digit())
        || time[..2].parse::<u8>().unwrap_or(24) > 23
        || time[3..].parse::<u8>().unwrap_or(60) > 59
    {
        return false;
    }
    // Calendar::validate has already checked the date format and the basic month and day ranges.
    let year = date[..4].parse::<u16>().unwrap_or(0);
    let month = date[5..7].parse::<usize>().unwrap_or(0);
    let day = date[8..].parse::<u8>().unwrap_or(0);
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    year >= 1000 && day <= days[month - 1]
}

fn calendar_links(space: &Space) -> HashMap<Uuid, Uuid> {
    crate::data_links::resolved_links(&space.nodes, &space.links)
        .iter()
        .filter(|link| link.data_type == DataType::CalendarTasks)
        .map(|link| (link.target.node_id, link.source.node_id))
        .collect()
}

fn linked_calendars(
    space: &Space,
    sources: impl Iterator<Item = Uuid>,
) -> Result<HashMap<Uuid, Calendar>> {
    let sources: HashSet<_> = sources.collect();
    space
        .nodes
        .iter()
        .filter(|node| sources.contains(&node.id))
        .map(|node| {
            let Content::Portal { payload, .. } = &node.content else {
                return Err(Error::Invalid("Choose a Calendar"));
            };
            Ok((node.id, Calendar::decode(payload)?))
        })
        .collect()
}

fn checklist(space: &Space, id: Uuid) -> Result<Checklist> {
    let node = space
        .nodes
        .iter()
        .find(|node| node.id == id)
        .ok_or(Error::Invalid("Choose a checklist"))?;
    Checklist::from_content(&node.content)
}

pub(crate) fn sync(
    previous: Option<&Space>,
    current: &mut Space,
    edited_checklist: Option<Uuid>,
) -> Result<()> {
    let before = previous.map(calendar_links).unwrap_or_default();
    let following = calendar_links(current);
    if before.is_empty() && following.is_empty() {
        return Ok(());
    }
    let mut calendars =
        linked_calendars(current, before.values().chain(following.values()).copied())?;
    let previous_calendars = match previous {
        Some(space) => linked_calendars(space, before.values().copied())?,
        None => HashMap::new(),
    };

    if let Some(previous) = previous {
        // Older revisions kept completion only in Checklist. Recover it before removing
        // or replacing a link, while the original checklist items are still available.
        for (source, prior) in &previous_calendars {
            if let Some(calendar) = calendars.get_mut(source) {
                calendar.inherit_legacy_completion(previous, *source, &prior.legacy_task_ids())?;
            }
        }

        if let Some(target) = edited_checklist
            && let Some(source) = following.get(&target)
            && before.get(&target) == Some(source)
            && let Some(calendar) = calendars.get_mut(source)
        {
            let prior: HashMap<_, _> = checklist(previous, target)?
                .items
                .into_iter()
                .map(|item| (item.id, item.done))
                .collect();
            let mut changes: HashMap<_, _> = checklist(current, target)?
                .items
                .into_iter()
                .filter(|item| prior.get(&item.id).is_some_and(|done| *done != item.done))
                .map(|item| (item.id, item))
                .collect();
            for entry in &mut calendar.entries {
                if entry.task
                    && let Some(item) = changes.remove(&entry.id)
                {
                    entry.done = Some(item.done);
                    entry.completion = item.completion;
                }
            }
        }
    }

    for node in &mut current.nodes {
        if let Some(calendar) = calendars.get(&node.id) {
            calendar.store(&mut node.content)?;
            continue;
        }
        let previous_calendar = before
            .get(&node.id)
            .and_then(|id| previous_calendars.get(id));
        let next_calendar = following.get(&node.id).and_then(|id| calendars.get(id));
        if previous_calendar.is_none() && next_calendar.is_none() {
            continue;
        }
        let mut list = Checklist::from_content(&node.content)?;
        let linked_ids: HashSet<_> = previous_calendar
            .into_iter()
            .chain(next_calendar)
            .flat_map(|calendar| &calendar.entries)
            .filter(|entry| entry.task)
            .map(|entry| entry.id)
            .collect();
        list.items.retain(|item| !linked_ids.contains(&item.id));
        list.items.extend(
            next_calendar
                .into_iter()
                .flat_map(|calendar| &calendar.entries)
                .filter(|entry| entry.task)
                .map(|entry| ChecklistItem {
                    id: entry.id,
                    label: entry.label.clone(),
                    done: entry.done.unwrap_or_default(),
                    completion: entry.completion.clone(),
                    group_id: None,
                }),
        );
        let Content::Portal { payload, .. } = &mut node.content else {
            unreachable!()
        };
        *payload = serde_json::to_string(&list)?;
        Checklist::decode(payload)?;
    }
    Ok(())
}
