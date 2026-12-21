use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fmt::Write, path::PathBuf};
use uuid::Uuid;

use crate::{Content, Error, GalleryItem, Result, site::validate_public_url};

pub(crate) const TYPE_ID: &str = "forge.cinema-viewer";
const MAX_TIME_MS: u64 = 3_600_000_000;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Journal {
    pub url: Option<String>,
    #[serde(default)]
    pub sessions: Vec<Session>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patch: Option<GalleryItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Session {
    pub url: String,
    pub entries: Vec<Entry>,
    pub markdown: Option<GalleryItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Entry {
    Note {
        id: Uuid,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        occurred_at: Option<String>,
        time_ms: Option<u64>,
        text: String,
    },
    Capture {
        id: Uuid,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        occurred_at: Option<String>,
        time_ms: Option<u64>,
        name: String,
        image: GalleryItem,
    },
    Test {
        id: Uuid,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        occurred_at: Option<String>,
        clock: Option<Clock>,
        capture: Option<Capture>,
        protected: bool,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Clock {
    HtmlVideo,
    PlayerApi,
    AccessibleClock,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Capture {
    VideoRegion,
    VideoFrame,
    PageRegion,
}

impl Clock {
    fn label(self) -> &'static str {
        match self {
            Self::HtmlVideo => "HTML video clock",
            Self::PlayerApi => "Player API",
            Self::AccessibleClock => "Accessible playback clock",
        }
    }
}

impl Capture {
    fn label(self) -> &'static str {
        match self {
            Self::VideoRegion => "Visible video region",
            Self::VideoFrame => "Decoded video frame",
            Self::PageRegion => "Visible website",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Action {
    Open,
    Note {
        time_ms: Option<u64>,
        text: String,
    },
    Capture {
        time_ms: Option<u64>,
        file: PathBuf,
    },
    Test {
        clock: Option<Clock>,
        capture: Option<Capture>,
        protected: bool,
    },
    Delete {
        id: Uuid,
    },
    SetTime {
        id: Uuid,
        time_ms: u64,
    },
}

pub(crate) fn portal(content: &Content) -> bool {
    matches!(content, Content::Portal { type_id, schema_version: 1, .. } if type_id == TYPE_ID)
}

impl Journal {
    pub(crate) fn decode(payload: &str) -> Result<Self> {
        let value: Self = serde_json::from_str(payload)
            .map_err(|_| Error::Invalid("Invalid Cinema journal"))?;
        value.validate()?;
        Ok(value)
    }

    pub(crate) fn from_content(content: &Content) -> Result<Self> {
        match content {
            Content::Portal { payload, .. } if portal(content) => Self::decode(payload),
            _ => Err(Error::Invalid("Choose a Cinema node")),
        }
    }

    pub(crate) fn store(self, content: &mut Content) -> Result<()> {
        self.validate()?;
        if !portal(content) {
            return Err(Error::Invalid("Choose a Cinema node"));
        }
        if let Content::Portal { payload, .. } = content {
            *payload = serde_json::to_string(&self)?;
        }
        Ok(())
    }

    fn validate(&self) -> Result<()> {
        let mut urls = HashSet::new();
        for session in &self.sessions {
            validate_public_url(&session.url)?;
            if !urls.insert(session.url.as_str())
                || session.markdown.is_none()
                || session.entries.len() >= 5000
            {
                return Err(Error::Invalid("Invalid Cinema session"));
            }
            let mut ids = HashSet::new();
            let mut names = HashSet::new();
            for entry in &session.entries {
                if entry.id().is_nil()
                    || !ids.insert(entry.id())
                    || entry
                        .occurred_at()
                        .is_some_and(|date| !crate::checklist::valid_utc(date))
                    || entry.time().is_some_and(|time| time >= MAX_TIME_MS)
                {
                    return Err(Error::Invalid("Invalid Cinema event"));
                }
                match entry {
                    Entry::Note { text, .. }
                        if text.trim().is_empty()
                            || text.len() > 16 * 1024
                            || text.contains('\0') =>
                    {
                        return Err(Error::Invalid("Enter a Cinema message of up to 16 KiB"));
                    }
                    Entry::Capture { name, .. }
                        if name.len() > 40
                            || !name.ends_with(".png")
                            || !name.bytes().all(|byte| {
                                byte.is_ascii_digit()
                                    || byte == b'-'
                                    || b".pnguntimed".contains(&byte)
                            })
                            || !names.insert(name.as_str()) =>
                    {
                        return Err(Error::Invalid("Invalid Cinema frame name"));
                    }
                    _ => {}
                }
            }
        }
        if self
            .url
            .as_ref()
            .is_some_and(|url| !urls.contains(url.as_str()))
        {
            return Err(Error::Invalid("Invalid Cinema address"));
        }
        Ok(())
    }

    pub(crate) fn batch(&self) -> Vec<GalleryItem> {
        self.sessions
            .iter()
            .find(|session| Some(&session.url) == self.url.as_ref())
            .map(|session| session.assets().map(|(item, _)| *item).collect())
            .unwrap_or_default()
    }
}

impl Entry {
    pub(crate) fn id(&self) -> Uuid {
        match self {
            Self::Note { id, .. } | Self::Capture { id, .. } | Self::Test { id, .. } => *id,
        }
    }

    fn occurred_at(&self) -> Option<&str> {
        match self {
            Self::Note { occurred_at, .. }
            | Self::Capture { occurred_at, .. }
            | Self::Test { occurred_at, .. } => occurred_at.as_deref(),
        }
    }

    fn time(&self) -> Option<u64> {
        match self {
            Self::Note { time_ms, .. } | Self::Capture { time_ms, .. } => *time_ms,
            Self::Test { .. } => None,
        }
    }

    pub(crate) fn set_time(&mut self, time: u64) -> Result<()> {
        match self {
            Self::Note { time_ms, .. } | Self::Capture { time_ms, .. } => *time_ms = Some(time),
            Self::Test { .. } => {
                return Err(Error::Invalid("Only notes and frames have timecodes"));
            }
        }
        Ok(())
    }
}

impl Session {
    pub(crate) fn assets(&self) -> impl Iterator<Item = (&GalleryItem, &str)> {
        self.markdown
            .iter()
            .map(|item| (item, "notes.md"))
            .chain(self.entries.iter().filter_map(|entry| {
                if let Entry::Capture { image, name, .. } = entry {
                    Some((image, name.as_str()))
                } else {
                    None
                }
            }))
    }

    pub(crate) fn frame_name(&self, time: Option<u64>, exclude: Uuid) -> String {
        let base = time.map_or_else(|| "untimed".into(), |time| timecode(time).replace(':', "-"));
        let names: HashSet<_> = self
            .entries
            .iter()
            .filter_map(|entry| match entry {
                Entry::Capture { id, name, .. } if *id != exclude => Some(name.as_str()),
                _ => None,
            })
            .collect();
        let mut name = format!("{base}.png");
        for index in 2.. {
            if !names.contains(name.as_str()) {
                break;
            }
            name = format!("{base}-{index:02}.png");
        }
        name
    }

    pub(crate) fn markdown_text(&self) -> String {
        let mut text = String::from("# Cinema\n");
        self.write_chat(&mut text, "");
        text
    }

    pub(crate) fn write_chat(&self, text: &mut String, frame_prefix: &str) {
        let _ = writeln!(text, "\n## <{}>", self.url.replace(['<', '>'], ""));
        for entry in &self.entries {
            let time = entry.time().map_or_else(|| "No timecode".into(), timecode);
            let date = entry.occurred_at().unwrap_or("Date unavailable");
            match entry {
                Entry::Note { text: note, .. } => {
                    let _ = writeln!(text, "\n### {time} · {date}\n");
                    for line in note.lines() {
                        let _ = writeln!(text, "> {line}");
                    }
                }
                Entry::Capture { name, .. } => {
                    let _ = writeln!(
                        text,
                        "\n### {time} · {date}\n\n![{time}]({frame_prefix}{name})"
                    );
                }
                Entry::Test {
                    clock,
                    capture,
                    protected,
                    ..
                } => {
                    let capture = if *protected {
                        "Protected video"
                    } else {
                        capture.map_or("Unavailable", Capture::label)
                    };
                    let _ = writeln!(
                        text,
                        "\n### Playback test · {date}\n\n- Timecode: {}\n- Capture: {capture}",
                        clock.map_or("Manual", Clock::label)
                    );
                }
            }
        }
    }
}

fn timecode(time_ms: u64) -> String {
    let seconds = time_ms / 1000;
    format!(
        "{:02}:{:02}:{:02}",
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60
    )
}
