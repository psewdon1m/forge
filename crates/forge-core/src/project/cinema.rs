use super::*;
use crate::cinema::{Action, Entry, Journal, Session};
use crate::palette::{self, Histogram, Swatch};
use std::io::Read;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const MAX_FRAME_BYTES: u64 = 32 * 1024 * 1024;

fn item(asset: &AssetRef) -> GalleryItem {
    GalleryItem {
        asset_id: asset.asset_id,
        version_id: asset.version_id,
    }
}

impl Project {
    fn cinema_journal(space: &Space, id: Uuid) -> Result<Journal> {
        let node = space
            .nodes
            .iter()
            .find(|node| node.id == id)
            .ok_or(Error::Invalid("Cinema was removed"))?;
        Journal::from_content(&node.content)
    }

    pub fn cinema_palette(
        &self,
        id: Uuid,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<Vec<Swatch>> {
        let (space, _, _) = self.read_head()?;
        let journal = Self::cinema_journal(&space, id)?;
        let store = AssetStore::open(&self.root, &self.connection, false)?;
        self.cinema_swatches(&store, &journal, &mut checkpoint)
    }

    fn cinema_swatches(
        &self,
        store: &AssetStore,
        journal: &Journal,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<Vec<Swatch>> {
        let mut histogram = Histogram::default();
        let mut assets = self.connection.prepare(ASSET_METADATA_QUERY)?;
        for entry in journal.sessions.iter().flat_map(|session| &session.entries) {
            if let Entry::Capture { image, .. } = entry {
                checkpoint()?;
                let asset = managed_item(&mut assets, image)?;
                let (image, color) = store.analysis_image(&asset, checkpoint)?;
                palette::image_palette(image, &color, 6, &mut histogram, checkpoint)?;
            }
        }
        Ok(histogram.colors(6))
    }

    pub fn export_cinema(
        &mut self,
        id: Uuid,
        mut checkpoint: impl FnMut() -> Result<()>,
    ) -> Result<i64> {
        let (space, head, _) = self.read_head()?;
        let mut journal = Self::cinema_journal(&space, id)?;
        if !journal
            .sessions
            .iter()
            .any(|session| !session.entries.is_empty())
        {
            return Err(Error::Invalid(
                "Add a message or capture before exporting Cinema",
            ));
        }
        let store = AssetStore::open(&self.root, &self.connection, true)?;
        store.recover(&self.connection)?;
        let result = (|| {
            let palette =
                palette::swatch_svg(&self.cinema_swatches(&store, &journal, &mut checkpoint)?);
            let patch = store.prepare_generated_zip(
                &self.connection,
                "Cinema.zip".into(),
                journal.patch.as_ref().map(|patch| patch.asset_id),
                |file| {
                    let mut zip = ZipWriter::new(file);
                    let options =
                        SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
                    let zip_error = |_| Error::Invalid("Could not create the Cinema ZIP");
                    let mut chat = String::from("# Cinema\n\nDates are shown in UTC.\n");
                    let mut assets = self.connection.prepare(ASSET_METADATA_QUERY)?;
                    for (index, session) in journal.sessions.iter().enumerate() {
                        let folder = format!("frames/{:02}/", index + 1);
                        session.write_chat(&mut chat, &folder);
                        for entry in &session.entries {
                            if let Entry::Capture { image, name, .. } = entry {
                                checkpoint()?;
                                let asset = managed_item(&mut assets, image)?;
                                zip.start_file(format!("{folder}{name}"), options)
                                    .map_err(zip_error)?;
                                store.copy_verified_with_checkpoint(
                                    &asset,
                                    &mut zip,
                                    &mut checkpoint,
                                )?;
                            }
                        }
                    }
                    zip.start_file("chat.md", options).map_err(zip_error)?;
                    zip.write_all(chat.as_bytes())?;
                    zip.start_file("palette.svg", options).map_err(zip_error)?;
                    zip.write_all(palette.as_bytes())?;
                    zip.finish().map_err(zip_error)?;
                    Ok(())
                },
            )?;
            journal.patch = Some(item(&patch));
            self.apply_edit(
                EditRequest {
                    operation_id: Uuid::new_v4(),
                    base_revision: head,
                    change: Change::EditCinema { id, journal },
                },
                |_| Err(Error::Invalid("Cinema does not extract PDF text")),
                &[patch],
                &[],
            )
        })();
        if result.is_err() {
            store.recover(&self.connection)?;
        }
        result
    }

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
            .ok_or(Error::Invalid("Cinema was removed"))?;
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

        let occurred_at: String = self.connection.query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')",
            [],
            |row| row.get(0),
        )?;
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
                    occurred_at: Some(occurred_at),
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
                        return Err(Error::Invalid("Invalid Cinema PNG"));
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
                        occurred_at: Some(occurred_at),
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
                    occurred_at: Some(occurred_at),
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
                |_| Err(Error::Invalid("Cinema does not extract PDF text")),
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
