use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{Error, Project, RedactionRegion, Result, Uuid, raster, require_redaction_node};

const MAX_SCOPES: usize = 256;
const MAX_DRAFTS: usize = 1024;
const MAX_STATES: usize = 16;
type Key = (Uuid, Uuid, u32);

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RedactionDraftAction {
    Replace { regions: Vec<RedactionRegion> },
    Undo,
    Redo,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum MaskCopyDestination {
    Selected { pages: Vec<u32> },
    All,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RedactionMaskCopy {
    pub(super) page: u32,
    binding: String,
    revision: String,
    index: usize,
    destination: MaskCopyDestination,
}

impl RedactionMaskCopy {
    pub(super) fn destinations(&self, page_count: u32) -> Result<BTreeSet<u32>> {
        if !(1..=page_count).contains(&self.page) {
            return Err(stale());
        }
        let pages = match &self.destination {
            MaskCopyDestination::Selected { pages }
                if pages.len() < page_count as usize
                    && pages
                        .iter()
                        .all(|page| (1..=page_count).contains(page) && *page != self.page) =>
            {
                let distinct: BTreeSet<_> = pages.iter().copied().collect();
                if distinct.len() != pages.len() {
                    return Err(Error::Invalid("Choose each destination page once"));
                }
                distinct
            }
            MaskCopyDestination::All => {
                (1..=page_count).filter(|page| *page != self.page).collect()
            }
            _ => {
                return Err(Error::Invalid(
                    "Choose available destination pages or frames",
                ));
            }
        };
        if pages.is_empty() {
            return Err(Error::Invalid(
                "Choose at least one destination page or frame",
            ));
        }
        Ok(pages)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaskCopyResult {
    changed_pages: Vec<u32>,
    unchanged_pages: Vec<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftView {
    binding: String,
    revision: String,
    regions: Vec<RedactionRegion>,
    can_undo: bool,
    can_redo: bool,
}

#[derive(Clone)]
pub(super) struct DraftScope {
    pub(super) binding: String,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) baseline: Vec<RedactionRegion>,
    pub(super) approved: bool,
}

pub(super) struct DraftCopyPage {
    pub(super) scope: DraftScope,
    pub(super) stale_approval: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct History {
    revision: String,
    states: Vec<Vec<RedactionRegion>>,
    cursor: usize,
}

impl History {
    fn current(&self) -> Result<&[RedactionRegion]> {
        if self.states.len() > MAX_STATES {
            return Err(Error::Limit);
        }
        self.states
            .get(self.cursor)
            .map(Vec::as_slice)
            .ok_or_else(stale)
    }

    fn view(&self, scope: &DraftScope) -> Result<DraftView> {
        let regions = self.current()?;
        raster::validate_masks(scope.width, scope.height, regions)?;
        Ok(DraftView {
            binding: scope.binding.clone(),
            revision: self.revision.clone(),
            regions: regions.to_vec(),
            can_undo: self.cursor > 0,
            can_redo: self.cursor + 1 < self.states.len(),
        })
    }

    fn apply(&mut self, scope: &DraftScope, action: RedactionDraftAction) -> Result<bool> {
        match action {
            RedactionDraftAction::Replace { regions } => {
                raster::validate_masks(scope.width, scope.height, &regions)?;
                if self.current()? == regions {
                    return Ok(false);
                }
                self.states.truncate(self.cursor + 1);
                if self.states.len() == MAX_STATES {
                    self.states.remove(0);
                }
                self.states.push(regions);
                self.cursor = self.states.len() - 1;
            }
            RedactionDraftAction::Undo if self.cursor > 0 => self.cursor -= 1,
            RedactionDraftAction::Redo if self.cursor + 1 < self.states.len() => self.cursor += 1,
            _ => return Ok(false),
        }
        self.revision = Uuid::new_v4().to_string();
        Ok(true)
    }
}

#[derive(Clone)]
struct StoredDraft {
    binding: String,
    history: History,
}

#[derive(Default)]
pub(in crate::project) struct DraftStore {
    scopes: BTreeMap<Key, DraftScope>,
    session: BTreeMap<Key, StoredDraft>,
}

impl DraftStore {
    pub(super) fn set_approved(&mut self, key: Key, approved: bool) {
        if let Some(scope) = self.scopes.get_mut(&key) {
            scope.approved = approved;
        }
    }
}

fn stale() -> Error {
    Error::Link(
        "REDACTION_DRAFT_CHANGED",
        "The source preview or mask draft changed. Reopen this review",
    )
}

fn binding_row(key: Key) -> (String, String, u32) {
    (key.0.to_string(), key.1.to_string(), key.2)
}

fn write_draft(connection: &Connection, key: Key, draft: &StoredDraft) -> Result<()> {
    let (target, source, page) = binding_row(key);
    connection.execute(
        "INSERT INTO privacy_redaction_drafts (target_id, source_version_id, page, binding, history)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (target_id, source_version_id, page) DO UPDATE SET binding=excluded.binding, history=excluded.history",
        params![target, source, page, draft.binding, serde_json::to_vec(&draft.history)?],
    )?;
    Ok(())
}

impl Project {
    pub(super) fn keeps_redaction_drafts(&self, target: Uuid) -> Result<bool> {
        Ok(self.connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM privacy_redaction_draft_settings WHERE target_id = ?1)",
            [target.to_string()],
            |row| row.get(0),
        )?)
    }

    fn redaction_draft(&self, key: Key, binding: &str) -> Result<Option<History>> {
        if self.keeps_redaction_drafts(key.0)? {
            let (target, source, page) = binding_row(key);
            let bytes: Option<Vec<u8>> = self.connection.query_row(
                "SELECT history FROM privacy_redaction_drafts WHERE target_id=?1 AND source_version_id=?2 AND page=?3 AND binding=?4",
                params![target, source, page, binding], |row| row.get(0),
            ).optional()?;
            return bytes
                .map(|bytes| serde_json::from_slice(&bytes).map_err(Into::into))
                .transpose();
        }
        Ok(self
            .redaction_drafts
            .session
            .get(&key)
            .filter(|draft| draft.binding == binding)
            .map(|draft| draft.history.clone()))
    }

    fn draft_history(&self, key: Key, scope: &DraftScope) -> Result<History> {
        Ok(self
            .redaction_draft(key, &scope.binding)?
            .unwrap_or_else(|| History {
                revision: scope.binding.clone(),
                states: vec![scope.baseline.clone()],
                cursor: 0,
            }))
    }

    pub(super) fn register_redaction_draft(
        &mut self,
        key: Key,
        scope: DraftScope,
    ) -> Result<DraftView> {
        let scope = self.with_reopened_baseline(key, scope);
        let view = self.draft_history(key, &scope)?.view(&scope)?;
        if self.redaction_drafts.scopes.len() == MAX_SCOPES
            && !self.redaction_drafts.scopes.contains_key(&key)
        {
            self.redaction_drafts.scopes.pop_first();
        }
        self.redaction_drafts.scopes.insert(key, scope);
        Ok(view)
    }

    fn with_reopened_baseline(&self, key: Key, mut scope: DraftScope) -> DraftScope {
        if scope.baseline.is_empty()
            && let Some(previous) = self.redaction_drafts.scopes.get(&key)
            && previous.binding == scope.binding
            && !previous.approved
        {
            scope.baseline.clone_from(&previous.baseline);
        }
        scope
    }

    pub(super) fn require_current_draft_regions(
        &self,
        key: Key,
        binding: &str,
        regions: &[RedactionRegion],
    ) -> Result<()> {
        if let Some(history) = self.redaction_draft(key, binding)?
            && history.current()? != regions
        {
            return Err(stale());
        }
        Ok(())
    }

    fn require_draft_capacity(&self, keys: impl IntoIterator<Item = Key>) -> Result<()> {
        let mut new_rows = 0;
        for key in keys {
            let (target, source, page) = binding_row(key);
            let existed: bool = self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM privacy_redaction_drafts WHERE target_id=?1 AND source_version_id=?2 AND page=?3)",
                params![target, source, page], |row| row.get(0),
            )?;
            if !existed && !self.redaction_drafts.session.contains_key(&key) {
                new_rows += 1;
            }
        }
        if new_rows > 0 {
            let used = self.redaction_drafts.session.len() + new_rows;
            if used > MAX_DRAFTS {
                return Err(Error::Limit);
            }
            let at_limit: bool = self.connection.query_row(
                "SELECT count(*) > ?1 FROM privacy_redaction_drafts",
                [(MAX_DRAFTS - used) as i64],
                |row| row.get(0),
            )?;
            if at_limit {
                return Err(Error::Limit);
            }
        }
        Ok(())
    }

    fn store_redaction_draft(&mut self, key: Key, draft: StoredDraft) -> Result<()> {
        self.require_draft_capacity([key])?;
        if self.keeps_redaction_drafts(key.0)? {
            write_draft(&self.connection, key, &draft)?;
        } else {
            self.redaction_drafts.session.insert(key, draft);
        }
        Ok(())
    }

    pub(super) fn copy_raster_draft_mask(
        &mut self,
        target: Uuid,
        source: Uuid,
        request: &RedactionMaskCopy,
        origin: DraftScope,
        pages: BTreeMap<u32, DraftCopyPage>,
    ) -> Result<MaskCopyResult> {
        let key = (target, source, request.page);
        let origin = self.with_reopened_baseline(key, origin);
        if origin.binding != request.binding {
            return Err(stale());
        }
        let history = self.draft_history(key, &origin)?;
        if history.revision != request.revision {
            return Err(stale());
        }
        let mask = *history.current()?.get(request.index).ok_or_else(stale)?;
        raster::validate_masks(origin.width, origin.height, &[mask])?;
        let (mut writes, mut changed_pages, mut unchanged_pages) =
            (Vec::new(), Vec::new(), Vec::new());
        for (page, destination) in pages {
            let key = (target, source, page);
            let scope = self.with_reopened_baseline(key, destination.scope);
            raster::validate_masks(scope.width, scope.height, &[mask])
                .map_err(|_| Error::RedactionCopyBounds(page))?;
            let mut history = self.draft_history(key, &scope)?;
            let mut regions = history.current()?.to_vec();
            if regions.contains(&mask) {
                if destination.stale_approval {
                    // Retain the existing mask as a draft before revoking the stale approval.
                    if self.redaction_draft(key, &scope.binding)?.is_none() {
                        writes.push((
                            key,
                            StoredDraft {
                                binding: scope.binding,
                                history,
                            },
                        ));
                    }
                    changed_pages.push(page);
                } else {
                    unchanged_pages.push(page);
                }
                continue;
            }
            regions.push(mask);
            history.apply(&scope, RedactionDraftAction::Replace { regions })?;
            writes.push((
                key,
                StoredDraft {
                    binding: scope.binding,
                    history,
                },
            ));
            changed_pages.push(page);
        }
        if !changed_pages.is_empty() {
            self.require_draft_capacity(writes.iter().map(|(key, _)| *key))?;
            let keep = self.keeps_redaction_drafts(target)?;
            let tx = self.connection.transaction()?;
            if keep {
                for (key, draft) in &writes {
                    write_draft(&tx, *key, draft)?;
                }
            }
            for page in &changed_pages {
                tx.execute("DELETE FROM privacy_redaction_pdf_pages WHERE target_id=?1 AND source_version_id=?2 AND page=?3",
                    params![target.to_string(), source.to_string(), page])?;
            }
            tx.commit()?;
            if !keep {
                self.redaction_drafts.session.extend(writes);
            }
            for page in &changed_pages {
                self.redaction_drafts
                    .scopes
                    .remove(&(target, source, *page));
            }
            self.redaction_outputs.remove(&target);
        }
        Ok(MaskCopyResult {
            changed_pages,
            unchanged_pages,
        })
    }

    pub(super) fn retain_reopened_masks(&mut self, key: Key) -> Option<&'static str> {
        self.redaction_drafts.set_approved(key, false);
        let scope = self.redaction_drafts.scopes.get(&key)?.clone();
        if scope.baseline.is_empty() {
            return None;
        }
        let saved = (|| -> Result<()> {
            if self.redaction_draft(key, &scope.binding)?.is_none() {
                let history = self.draft_history(key, &scope)?;
                self.store_redaction_draft(
                    key,
                    StoredDraft {
                        binding: scope.binding,
                        history,
                    },
                )?;
            }
            Ok(())
        })();
        saved
            .err()
            .map(|_| "Approval was revoked. The mask draft could not be saved")
    }

    pub fn edit_redaction_draft(
        &mut self,
        target: Uuid,
        source: Uuid,
        page: Option<u32>,
        binding: &str,
        revision: &str,
        action: RedactionDraftAction,
    ) -> Result<DraftView> {
        let file = self.redaction_source(target, source)?;
        if page == Some(0) || self.redaction_page_renderer(&file).is_some() != page.is_some() {
            return Err(stale());
        }
        let key = (target, source, page.unwrap_or(0));
        let scope = self
            .redaction_drafts
            .scopes
            .get(&key)
            .filter(|scope| scope.binding == binding)
            .ok_or_else(stale)?;
        if scope.approved {
            return Err(Error::Link(
                "REDACTION_DRAFT_APPROVED",
                "Reopen the approval before editing this mask plan",
            ));
        }
        let mut history = self.draft_history(key, scope)?;
        if history.revision != revision {
            return Err(stale());
        }
        let changed = history.apply(scope, action)?;
        let view = history.view(scope)?;
        if changed {
            self.store_redaction_draft(
                key,
                StoredDraft {
                    binding: binding.into(),
                    history,
                },
            )?;
        }
        Ok(view)
    }

    pub fn set_redaction_draft_retention(&mut self, target: Uuid, keep: bool) -> Result<()> {
        let (space, _, _) = self.read_data_head()?;
        require_redaction_node(&space, target)?;
        if keep == self.keeps_redaction_drafts(target)? {
            return Ok(());
        }
        let target_id = target.to_string();
        let tx = self.connection.transaction()?;
        let mut session = Vec::new();
        if keep {
            tx.execute(
                "INSERT INTO privacy_redaction_draft_settings (target_id) VALUES (?1)",
                [&target_id],
            )?;
            for (&key, draft) in self
                .redaction_drafts
                .session
                .iter()
                .filter(|(key, _)| key.0 == target)
            {
                write_draft(&tx, key, draft)?;
            }
        } else {
            {
                let mut rows = tx.prepare("SELECT source_version_id, page, binding, history FROM privacy_redaction_drafts WHERE target_id=?1")?;
                let mut query = rows.query([&target_id])?;
                while let Some(row) = query.next()? {
                    let source: String = row.get(0)?;
                    let history: Vec<u8> = row.get(3)?;
                    if let (Ok(source), Ok(history)) =
                        (Uuid::parse_str(&source), serde_json::from_slice(&history))
                    {
                        session.push((
                            (target, source, row.get(1)?),
                            StoredDraft {
                                binding: row.get(2)?,
                                history,
                            },
                        ));
                    }
                }
            }
            tx.execute(
                "DELETE FROM privacy_redaction_drafts WHERE target_id=?1",
                [&target_id],
            )?;
            tx.execute(
                "DELETE FROM privacy_redaction_draft_settings WHERE target_id=?1",
                [&target_id],
            )?;
        }
        tx.commit()?;
        self.redaction_drafts
            .session
            .retain(|key, _| key.0 != target);
        self.redaction_drafts.session.extend(session);
        Ok(())
    }
}
