use image::{GrayImage, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ComponentModel {
    BiRefNetV2,
    Sam3,
    Parallax,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ComponentSettings {
    AutoMask,
    SelectObject {
        prompt: String,
        points: Vec<SelectionPoint>,
        candidate: u8,
    },
    Parallax {
        strength: f32,
        x: f32,
        y: f32,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SelectionPoint {
    pub x: f32,
    pub y: f32,
    pub include: bool,
}

impl ComponentSettings {
    pub(crate) fn model(&self) -> ComponentModel {
        match self {
            Self::AutoMask => ComponentModel::BiRefNetV2,
            Self::SelectObject { .. } => ComponentModel::Sam3,
            Self::Parallax { .. } => ComponentModel::Parallax,
        }
    }

    pub(crate) fn validate(&self) -> Result<()> {
        match self {
            Self::AutoMask => {}
            Self::SelectObject {
                prompt,
                points,
                candidate,
            } => {
                if prompt.len() > 512
                    || prompt.chars().any(char::is_control)
                    || points.len() > 32
                    || *candidate >= 32
                    || points.iter().any(|point| {
                        !(0. ..=1.).contains(&point.x) || !(0. ..=1.).contains(&point.y)
                    })
                {
                    return Err(Error::Invalid("Invalid object selection"));
                }
            }
            Self::Parallax { strength, x, y } => {
                if !(0. ..=0.15).contains(strength)
                    || !(-1. ..=1.).contains(x)
                    || !(-1. ..=1.).contains(y)
                {
                    return Err(Error::Invalid("Invalid parallax settings"));
                }
            }
        }
        Ok(())
    }
}

pub(crate) fn mask_image(mask: &GrayImage) -> RgbaImage {
    RgbaImage::from_fn(mask.width(), mask.height(), |x, y| {
        let value = mask.get_pixel(x, y)[0];
        Rgba([value, value, value, 255])
    })
}

pub(crate) fn cutout(mut source: RgbaImage, mask: &GrayImage) -> RgbaImage {
    for (pixel, coverage) in source.pixels_mut().zip(mask.pixels()) {
        pixel[3] = ((u16::from(pixel[3]) * u16::from(coverage[0]) + 127) / 255) as u8;
    }
    source
}

pub(crate) fn displace(
    source: RgbaImage,
    depth: &GrayImage,
    strength: f32,
    offset_x: f32,
    offset_y: f32,
) -> RgbaImage {
    if strength == 0. || (offset_x == 0. && offset_y == 0.) {
        return source;
    }
    let max_x = source.width().saturating_sub(1) as f32;
    let max_y = source.height().saturating_sub(1) as f32;
    let scale = strength * max_x.min(max_y);
    RgbaImage::from_fn(source.width(), source.height(), |x, y| {
        let shift = (f32::from(depth.get_pixel(x, y)[0]) / 255. - 0.5) * scale;
        let px = (x as f32 - offset_x * shift).clamp(0., max_x);
        let py = (y as f32 - offset_y * shift).clamp(0., max_y);
        image::imageops::interpolate_bilinear(&source, px, py).unwrap_or(*source.get_pixel(x, y))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coverage_multiplies_existing_alpha() {
        let source = RgbaImage::from_pixel(2, 1, Rgba([20, 40, 60, 128]));
        let mask = GrayImage::from_raw(2, 1, vec![128, 0]).unwrap();
        let image = cutout(source, &mask);
        assert_eq!(image.get_pixel(0, 0).0, [20, 40, 60, 64]);
        assert_eq!(image.get_pixel(1, 0)[3], 0);
        assert_eq!(mask_image(&mask).get_pixel(0, 0).0, [128, 128, 128, 255]);
    }

    #[test]
    fn centered_parallax_retains_the_original_image() {
        let source = RgbaImage::from_pixel(2, 1, Rgba([20, 40, 60, 128]));
        let depth = GrayImage::from_raw(2, 1, vec![0, 255]).unwrap();
        assert_eq!(displace(source.clone(), &depth, 0.05, 0., 0.), source);
    }
}

use std::{
    cell::{Cell, RefCell},
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread,
    time::{Duration, Instant},
};

struct Worker {
    model: ComponentModel,
    child: Child,
    request: ChildStdin,
    replies: Receiver<String>,
    used: Instant,
}

thread_local! {
    static WORKER: RefCell<Option<Worker>> = const { RefCell::new(None) };
    static KEEP_DOWNLOADED_WORKER: Cell<bool> = const { Cell::new(false) };
}

pub(crate) struct BatchWorker {
    previous: bool,
}

impl BatchWorker {
    pub(crate) fn keep_until_end() -> Self {
        Self {
            previous: KEEP_DOWNLOADED_WORKER.replace(true),
        }
    }
}

impl Drop for BatchWorker {
    fn drop(&mut self) {
        KEEP_DOWNLOADED_WORKER.set(self.previous);
        if !self.previous {
            WORKER.with_borrow_mut(|worker| {
                if worker
                    .as_ref()
                    .is_some_and(|worker| worker.model == ComponentModel::Sam3)
                {
                    *worker = None;
                }
            });
        }
    }
}

fn read_replies(output: impl Read, replies: SyncSender<String>) {
    let mut reader = BufReader::new(output);
    loop {
        let mut line = String::new();
        if !matches!(reader.by_ref().take(32).read_line(&mut line), Ok(1..))
            || replies.send(line).is_err()
        {
            return;
        }
    }
}

impl Worker {
    fn start(
        model: ComponentModel,
        python: &Path,
        worker: &Path,
        directory: &Path,
    ) -> Result<Self> {
        let mut command = Command::new(python);
        command
            .args(["-I", "-B", "-X", "utf8"])
            .arg(worker)
            .args(["--worker", model.installation().0])
            .arg(directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn()?;
        let request = child.stdin.take().expect("component stdin configured");
        let output = child.stdout.take().expect("component stdout configured");
        let (send, replies) = sync_channel(1);
        thread::spawn(move || read_replies(output, send));
        Ok(Self {
            model,
            child,
            request,
            replies,
            used: Instant::now(),
        })
    }

    fn send(&mut self, request: &[u8]) -> std::io::Result<()> {
        self.request.write_all(request)?;
        self.request.flush()
    }

    fn ready(&mut self, model: ComponentModel) -> bool {
        self.model == model
            && self.used.elapsed() < Duration::from_secs(80)
            && matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run_error() -> Error {
    Error::Link(
        "PIPELINE_COMPONENT_RUN",
        "The local component could not process this image.",
    )
}

pub(crate) fn mask(source: &RgbaImage, settings: &ComponentSettings) -> Result<GrayImage> {
    let model = settings.model();
    let (id, version, runtime) = model.installation();
    let unavailable = Error::Link("PIPELINE_COMPONENT_REQUIRED", model.message());
    let optional = matches!(model, ComponentModel::Sam3);
    let root_variable = if optional {
        "FORGE_PIPELINE_COMPONENTS"
    } else {
        "FORGE_BUILTIN_COMPONENTS"
    };
    let root = std::env::var_os(root_variable).map(PathBuf::from);
    let worker_path = std::env::var_os("FORGE_PIPELINE_COMPONENT_WORKER").map(PathBuf::from);
    let (Some(root), Some(worker_path)) = (root, worker_path) else {
        return Err(unavailable);
    };
    let directory = root.join(id).join(version);
    let runtime = root.join("runtime-v1").join(runtime);
    let python = if optional {
        runtime.join("Scripts").join("python.exe")
    } else {
        runtime.join("python.exe")
    };
    if !python.is_file()
        || !runtime.join("ready").is_file()
        || fs::read_to_string(directory.join("ready")).as_deref().ok() != Some(version)
    {
        return Err(unavailable);
    }
    let scratch = std::env::temp_dir().join(format!("forge-pipeline-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&scratch)?;
    let scratch = Scratch(scratch);
    let input = scratch.0.join("input.png");
    let parameters = scratch.0.join("settings.json");
    let output = scratch.0.join("output.png");
    source.save(&input).map_err(|error| match error {
        image::ImageError::IoError(error) => Error::Io(error),
        _ => run_error(),
    })?;
    fs::write(&parameters, serde_json::to_vec(settings)?)?;
    let mut request = serde_json::to_vec(&[&input, &parameters, &output])?;
    request.push(b'\n');
    WORKER.with_borrow_mut(|cached| -> Result<()> {
        if !cached.as_mut().is_some_and(|worker| worker.ready(model)) {
            *cached = None;
        }
        if cached
            .as_mut()
            .is_some_and(|worker| worker.send(&request).is_err())
        {
            *cached = None;
        }
        if cached.is_none() {
            let mut worker = Worker::start(model, &python, &worker_path, &directory)?;
            worker.send(&request)?;
            *cached = Some(worker);
        }
        let reply = cached
            .as_ref()
            .expect("component worker started")
            .replies
            .recv_timeout(Duration::from_secs(180));
        if let Some(worker) = cached.as_mut() {
            worker.used = Instant::now();
        }
        if optional && !KEEP_DOWNLOADED_WORKER.get() {
            // Release the downloaded runtime and weights when this request finishes.
            *cached = None;
        }
        match reply.as_deref() {
            Ok("ok\n" | "ok\r\n") => Ok(()),
            Ok("failed\n" | "failed\r\n") => Err(run_error()),
            _ => {
                *cached = None;
                Err(run_error())
            }
        }
    })?;
    let result = image::open(&output).map_err(|_| run_error())?.into_luma8();
    if result.dimensions() != source.dimensions() {
        return Err(run_error());
    }
    Ok(result)
}
impl ComponentModel {
    pub(crate) fn installation(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::BiRefNetV2 => ("biRefNetV2", "lite-dis5k-q8-v1", "base"),
            Self::Sam3 => ("sam3", "image-onnx-0.7.0-v1", "sam3"),
            Self::Parallax => ("parallax", "depth-v2-small-q4-v1", "base"),
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::BiRefNetV2 => "Repair Forge to restore the built-in BiRefNet v2 component.",
            Self::Sam3 => "Install SAM 3 in Settings → Components.",
            Self::Parallax => {
                "Repair Forge to restore the built-in Depth Anything V2 component, or connect a depth map."
            }
        }
    }
}
