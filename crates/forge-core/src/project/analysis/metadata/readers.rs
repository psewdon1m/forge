use std::{
    collections::BTreeMap,
    env,
    fs::{File, symlink_metadata},
    io::Read,
    path::{Path, PathBuf},
};

use serde_json::json;

use super::{Project, Tools, digest, forensic::credential_readers, tools::reader_file_stamp};
use crate::local_tool::executable;

const OCR: &[&str] = &[
    "ocr/tesseract.cjs",
    "ocr/eng.traineddata",
    "ocr/rus.traineddata",
];
const INTELLIGENCE: &[&str] = &[
    "yolox.onnx",
    "open-vocabulary/owlvit.onnx",
    "open-vocabulary/tokenizer.json",
    "open-vocabulary/tokenizer_config.json",
    "node_modules/onnxruntime-node/package.json",
    "node_modules/onnxruntime-common/package.json",
    "whisper/whisper-cli.exe",
    "whisper/ggml-tiny.bin",
];

fn local_files(runtime: Option<&Path>, names: &[&str]) -> Vec<String> {
    names
        .iter()
        .map(|name| reader_file_stamp(runtime.map(|runtime| runtime.join(name)).as_deref()))
        .collect()
}

fn reader_manifest(path: &Path) -> Option<Vec<u8>> {
    const LIMIT: u64 = 4096;
    if !symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let file = File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= LIMIT).then_some(bytes)
}

impl Project {
    pub fn metadata_reader_profiles() -> BTreeMap<&'static str, String> {
        let core = env::current_exe().ok();
        let bin = core.as_deref().and_then(Path::parent);
        let runtime = env::var_os("FORGE_OBJECT_RUNTIME")
            .map(PathBuf::from)
            .or_else(|| bin.map(|bin| bin.join("metadata-tools/file-intelligence")))
            .filter(|path| path.is_absolute());
        let runtime = runtime.as_deref();
        let bundled_runtime = (|| {
            let expected = reader_manifest(&bin?.join("metadata-runtime.json"))?;
            let installed = reader_manifest(&runtime?.join(".forge-runtime.json"))?;
            (expected == installed).then(|| digest(&expected))
        })();
        let development_runtime = runtime
            .and_then(|runtime| reader_manifest(&runtime.join("runtime.json")))
            .map(|manifest| digest(&manifest));
        let core = reader_file_stamp(core.as_deref());
        let ocr = local_files(runtime, OCR);
        let pdf_renderer = env::var_os("FORGE_METADATA_PDF_RENDERER")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .and_then(|path| reader_manifest(&path))
            .map(|bytes| digest(&bytes));
        let tools = Tools::detect();
        let credentials = credential_readers().map(|path| reader_file_stamp(path.as_deref()));
        let media = executable("FORGE_MEDIA_FFMPEG", "ffmpeg");
        let speech = env::var("FORGE_INSPECTION_SPEECH_PROFILE").ok();
        let components = env::var_os("FORGE_PIPELINE_COMPONENTS").map(PathBuf::from);
        let optional_readers = local_files(
            components.as_deref(),
            &[
                "owlVit/owlvit-q8-v1/ready",
                "owlVit/owlvit-q8-v1/owlvit.onnx",
                "whisper/whisper-tiny-v1/ready",
                "whisper/whisper-tiny-v1/ggml-tiny.bin",
            ],
        );
        // These digests scope the cache, including the tools available to each reader.
        [
            ("deep", json!(["deep-v6", core, tools.stamp()])),
            (
                "forensic",
                json!([
                    "forensic-v12",
                    core,
                    credentials,
                    pdf_renderer,
                    ocr,
                    bundled_runtime,
                    reader_file_stamp(tools.exiftool.as_deref())
                ]),
            ),
            (
                "intelligence",
                json!([
                    "intelligence-v4",
                    core,
                    ocr,
                    bundled_runtime,
                    development_runtime,
                    local_files(runtime, INTELLIGENCE),
                    reader_file_stamp(media.as_deref()),
                    reader_file_stamp(tools.ffprobe.as_deref()),
                    speech,
                    optional_readers
                ]),
            ),
        ]
        .into_iter()
        .map(|(kind, inputs)| (kind, digest(inputs.to_string().as_bytes())))
        .collect()
    }
}
