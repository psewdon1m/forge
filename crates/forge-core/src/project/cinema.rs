use super::*;
use crate::cinema::{Action, Entry, Journal, Session};
use std::io::Read;

const MAX_FRAME_BYTES: u64 = 32 * 1024 * 1024;

fn item(asset: &AssetRef) -> GalleryItem {
    GalleryItem {
        asset_id: asset.asset_id,
        version_id: asset.version_id,
    }
}

impl Project {
    pub fn update_cinema(
        &mut self,
        id: Uuid,
        url: String,
        action: Action,
    ) -> Result<(i64, Journal)> {
        crate::site::validate_public_url(&url)?;
        let (space, head, _) = self.read_data_head()?;
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == id)
            .ok_or(Error::Invalid("Cinema Viewer was removed"))?;
        let mut journal = Journal::from_content(&node.content)?;
        let opening = matches!(action, Action::Open);
        if opening && journal.url.as_deref() == Some(&url) {
            return Ok((head, journal));
        }
        let old = journal
            .sessions
            .iter()
            .position(|session| session.url == url);
        let index = old.unwrap_or(journal.sessions.len());
        if old.is_none() {
            journal.sessions.push(Session {
                url: url.clone(),
                entries: Vec::new(),
                markdown: None,
            });
        }
        journal.url = Some(url);

        let store = AssetStore::open(&self.root, &self.connection, true)?;
        store.recover(&self.connection)?;
        let result = (|| {
            let mut staged = Vec::new();
            let session = &mut journal.sessions[index];
            let id_for_entry = Uuid::new_v4();
            match action {
                Action::Open => {}
                Action::Note { time_ms, text } => session.entries.push(Entry::Note {
                    id: id_for_entry,
                    time_ms,
                    text,
                }),
                Action::Capture { time_ms, file } => {
                    let mut bytes = Vec::new();
                    File::open(file)?
                        .take(MAX_FRAME_BYTES + 1)
                        .read_to_end(&mut bytes)?;
                    if bytes.len() as u64 > MAX_FRAME_BYTES
                        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                    {
                        return Err(Error::Invalid("Invalid Cinema Viewer PNG"));
                    }
                    let name = session.frame_name(time_ms, id_for_entry);
                    let asset = store.prepare_generated_image(
                        &self.connection,
                        name.clone(),
                        AssetFormat::Png,
                        &bytes,
                        || Ok(()),
                    )?;
                    session.entries.push(Entry::Capture {
                        id: id_for_entry,
                        time_ms,
                        name,
                        image: item(&asset),
                    });
                    staged.push(asset);
                }
                Action::Test {
                    clock,
                    capture,
                    protected,
                } => session.entries.push(Entry::Test {
                    id: id_for_entry,
                    clock,
                    capture,
                    protected,
                }),
                Action::Delete { id } => {
                    let entry = session
                        .entries
                        .iter()
                        .position(|entry| entry.id() == id)
                        .ok_or(Error::Invalid("The journal entry was removed"))?;
                    session.entries.remove(entry);
                }
                Action::SetTime { id, time_ms } => {
                    let name = session.frame_name(Some(time_ms), id);
                    let entry = session
                        .entries
                        .iter_mut()
                        .find(|entry| entry.id() == id)
                        .ok_or(Error::Invalid("The journal entry was removed"))?;
                    entry.set_time(time_ms)?;
                    if let Entry::Capture {
                        name: old_name,
                        image,
                        ..
                    } = entry
                        && *old_name != name
                    {
                        let previous = managed_item(
                            &mut self.connection.prepare(ASSET_METADATA_QUERY)?,
                            image,
                        )?;
                        let mut bytes = Vec::new();
                        store.copy_verified(&previous, &mut bytes)?;
                        let asset = store.prepare_generated_image(
                            &self.connection,
                            name.clone(),
                            AssetFormat::Png,
                            &bytes,
                            || Ok(()),
                        )?;
                        *old_name = name;
                        *image = item(&asset);
                        staged.push(asset);
                    }
                }
            }
            if session.markdown.is_none() || !opening {
                let asset = store.prepare_generated_markdown(
                    &self.connection,
                    &session.markdown_text(),
                    session.markdown.map(|item| item.asset_id),
                )?;
                session.markdown = Some(item(&asset));
                staged.push(asset);
            }
            let revision = self.apply_edit(
                EditRequest {
                    operation_id: Uuid::new_v4(),
                    base_revision: head,
                    change: Change::EditCinema {
                        id,
                        journal: journal.clone(),
                    },
                },
                |_| Err(Error::Invalid("Cinema Viewer does not extract PDF text")),
                &staged,
                &[],
            )?;
            Ok((revision, journal))
        })();
        if result.is_err() {
            store.recover(&self.connection)?;
        }
        result
    }
}
