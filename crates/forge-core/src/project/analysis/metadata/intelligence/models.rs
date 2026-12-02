use serde_json::{Value, json};

use super::{Intelligence, Status, structures::le};

const JSON_LIMIT: usize = 8 * 1024 * 1024;
const MODEL_ITEMS: usize = 256;

pub(super) fn inspect(report: &mut Intelligence, file: &str, extension: &str, bytes: &[u8]) {
    let (analyzer, status) = if bytes.starts_with(b"glTF") {
        ("glTF model", glb(report, file, bytes))
    } else if extension == "gltf" {
        ("glTF model", gltf(report, file, bytes))
    } else if bytes.starts_with(crate::assets::FBX_BINARY) {
        ("FBX model", fbx_binary(report, file, bytes))
    } else if extension == "fbx" && crate::assets::is_fbx_header(bytes) {
        ("FBX model", fbx_ascii(report, file, bytes))
    } else if bytes.starts_with(b"#usda") {
        ("USD text layer", usda(report, file, bytes))
    } else if bytes.starts_with(b"PXR-USDC") {
        ("USD binary layer", Status::Unsupported)
    } else if extension == "obj" {
        ("OBJ model", obj(report, file, bytes))
    } else {
        return;
    };
    report.coverage(file, analyzer, status);
    match status {
        Status::Limit => report.diagnostic(
            file,
            analyzer,
            status,
            "The model exceeds the structural inspection budget.",
        ),
        Status::Malformed => report.diagnostic(
            file,
            analyzer,
            status,
            "The model structure could not be parsed.",
        ),
        Status::Unsupported => report.diagnostic(
            file,
            analyzer,
            status,
            "Scene traversal for this encoding is unavailable.",
        ),
        _ => {}
    }
}

fn glb(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    let (Some(version), Some(length), Some(chunk)) =
        (le::<4>(bytes, 4), le::<4>(bytes, 8), le::<4>(bytes, 12))
    else {
        return Status::Malformed;
    };
    if u32::from_le_bytes(version) != 2
        || u32::from_le_bytes(length) as usize != bytes.len()
        || bytes.get(16..20) != Some(b"JSON")
    {
        return Status::Malformed;
    }
    let length = u32::from_le_bytes(chunk) as usize;
    let Some(data) = bytes.get(20..20 + length) else {
        return Status::Malformed;
    };
    report.block(file, "GLB JSON chunk", 12, length + 8);
    let next = length + 20;
    if bytes.get(next + 4..next + 8) == Some(b"BIN\0") {
        report.block(file, "GLB BIN chunk", next, bytes.len() - next);
    }
    gltf(report, file, data)
}

fn items<'a>(object: &'a Value, property: &str) -> &'a [Value] {
    object
        .get(property)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn name(item: &Value) -> Option<String> {
    item.get("name")
        .and_then(Value::as_str)
        .map(|name| name.chars().take(160).collect())
}

fn index(value: Option<&Value>) -> Option<usize> {
    usize::try_from(value?.as_u64()?).ok()
}

fn gltf(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    if bytes.len() > JSON_LIMIT {
        return Status::Limit;
    }
    let Ok(scene) = serde_json::from_slice::<Value>(bytes) else {
        return Status::Malformed;
    };
    if scene.pointer("/asset/version").and_then(Value::as_str) != Some("2.0") {
        return Status::Malformed;
    }
    for (label, key) in [
        ("Scenes", "scenes"),
        ("Nodes", "nodes"),
        ("Meshes", "meshes"),
        ("Materials", "materials"),
        ("Textures", "textures"),
        ("Images", "images"),
        ("Clips", "animations"),
        ("Skins", "skins"),
        ("Cameras", "cameras"),
    ] {
        report.fact(file, "glTF", label, json!(items(&scene, key).len()));
    }
    report.fact(file, "glTF", "Units", json!("metres"));
    if let Some(generator) = scene.pointer("/asset/generator").and_then(Value::as_str) {
        report.fact(
            file,
            "glTF",
            "Generator",
            json!(generator.chars().take(160).collect::<String>()),
        );
    }
    let nodes: Vec<_> = items(&scene, "nodes").iter().take(MODEL_ITEMS).enumerate().map(|(id, node)| {
        let children: Vec<_> = items(node, "children").iter().filter_map(Value::as_u64).take(64).collect();
        json!({"index": id, "name": name(node), "children": children, "mesh": index(node.get("mesh"))})
    }).collect();
    report.fact(file, "glTF", "Scene nodes", json!(nodes));
    let accessors = items(&scene, "accessors");
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut vertices = 0u64;
    let mut triangles = 0u64;
    let mut limited = items(&scene, "nodes").len() > MODEL_ITEMS;
    for mesh in items(&scene, "meshes").iter().take(MODEL_ITEMS) {
        let primitives = items(mesh, "primitives");
        limited |= primitives.len() > MODEL_ITEMS;
        for primitive in primitives.iter().take(MODEL_ITEMS) {
            let Some(position) = index(primitive.pointer("/attributes/POSITION"))
                .and_then(|index| accessors.get(index))
            else {
                continue;
            };
            let count = position.get("count").and_then(Value::as_u64).unwrap_or(0);
            vertices = vertices.saturating_add(count);
            let indices = index(primitive.get("indices"))
                .and_then(|index| accessors.get(index))
                .and_then(|accessor| accessor.get("count"))
                .and_then(Value::as_u64)
                .unwrap_or(count);
            let count = match primitive.get("mode").and_then(Value::as_u64).unwrap_or(4) {
                4 => indices / 3,
                5 | 6 => indices.saturating_sub(2),
                _ => 0,
            };
            triangles = triangles.saturating_add(count);
            accumulate_bounds(position, &mut min, &mut max);
        }
    }
    report.metric(file, "glTF", "Primitive vertices", json!(vertices));
    report.metric(file, "glTF", "Primitive triangles", json!(triangles));
    if min.iter().chain(&max).all(|value| value.is_finite()) {
        report.metric(
            file,
            "glTF",
            "Mesh-local bounds",
            json!({"min": min, "max": max}),
        );
    }
    for (key, label) in [
        ("materials", "Material names"),
        ("animations", "Animation names"),
    ] {
        let values: Vec<_> = items(&scene, key)
            .iter()
            .take(MODEL_ITEMS)
            .filter_map(name)
            .collect();
        report.fact(file, "glTF", label, json!(values));
    }
    for source in items(&scene, "images")
        .iter()
        .chain(items(&scene, "buffers"))
        .take(MODEL_ITEMS)
    {
        if let Some(uri) = source.get("uri").and_then(Value::as_str)
            && !uri.starts_with("data:")
        {
            report.fact(
                file,
                "glTF",
                "Declared dependency",
                json!(uri.chars().take(256).collect::<String>()),
            );
        }
    }
    if limited || items(&scene, "meshes").len() > MODEL_ITEMS {
        Status::Limit
    } else {
        Status::Complete
    }
}

fn accumulate_bounds(position: &Value, min: &mut [f64; 3], max: &mut [f64; 3]) {
    let ([a, b, c], [x, y, z]) = (items(position, "min"), items(position, "max")) else {
        return;
    };
    for (axis, (lo, hi)) in [a, b, c].into_iter().zip([x, y, z]).enumerate() {
        if let (Some(lo), Some(hi)) = (lo.as_f64(), hi.as_f64()) {
            min[axis] = min[axis].min(lo);
            max[axis] = max[axis].max(hi);
        }
    }
}

fn obj(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    if bytes.len() > JSON_LIMIT {
        return Status::Limit;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Status::Malformed;
    };
    let mut vertices = 0;
    let mut faces = 0;
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for line in text.lines() {
        let mut words = line.split_ascii_whitespace();
        match words.next() {
            Some("v") => {
                let positions: Vec<_> = words
                    .take(3)
                    .filter_map(|word| word.parse::<f64>().ok())
                    .filter(|value| value.is_finite())
                    .collect();
                if positions.len() == 3 {
                    vertices += 1;
                    for (axis, coordinate) in positions.into_iter().enumerate() {
                        min[axis] = min[axis].min(coordinate);
                        max[axis] = max[axis].max(coordinate);
                    }
                }
            }
            Some("f") => faces += 1,
            Some("mtllib") => report.fact(
                file,
                "OBJ",
                "Declared material library",
                json!(
                    words
                        .collect::<Vec<_>>()
                        .join(" ")
                        .chars()
                        .take(256)
                        .collect::<String>()
                ),
            ),
            _ => {}
        }
    }
    if vertices == 0 {
        return Status::Malformed;
    }
    report.metric(file, "OBJ", "Vertices", json!(vertices));
    report.metric(file, "OBJ", "Faces", json!(faces));
    report.metric(file, "OBJ", "Bounds", json!({"min": min, "max": max}));
    Status::Complete
}

fn usda(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    if bytes.len() > JSON_LIMIT {
        return Status::Limit;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Status::Malformed;
    };
    let mut prims = Vec::new();
    let mut depth: usize = 0;
    let mut quoted = false;
    for line in text.lines() {
        let line = line.trim();
        if !quoted && line.starts_with('#') {
            continue;
        }
        if !quoted {
            for (parameter, label) in [
                ("metersPerUnit", "Meters per unit"),
                ("upAxis", "Up axis"),
                ("framesPerSecond", "Frames per second"),
            ] {
                if let Some(value) = line
                    .strip_prefix(parameter)
                    .and_then(|value| value.trim_start().strip_prefix('='))
                {
                    let value = value.trim().trim_matches('"');
                    report.fact(
                        file,
                        "USDA",
                        label,
                        value.parse::<f64>().map_or_else(
                            |_| json!(value.chars().take(160).collect::<String>()),
                            |number| json!(number),
                        ),
                    );
                }
            }
            if let Some(declaration) = line
                .strip_prefix("def ")
                .or_else(|| line.strip_prefix("class "))
                && let Some((kind, rest)) = declaration.split_once('"')
                && let Some((name, _)) = rest.split_once('"')
            {
                if prims.len() == MODEL_ITEMS {
                    return Status::Limit;
                }
                prims.push(json!({"type": kind.trim(), "name": name.chars().take(160).collect::<String>(), "depth": depth}));
            }
            if let Some((declaration, value)) = line.split_once('=')
                && declaration.split_whitespace().any(|word| {
                    matches!(
                        word,
                        "asset" | "asset[]" | "references" | "payload" | "subLayers"
                    )
                })
            {
                for dependency in value.split('@').skip(1).step_by(2).take(8) {
                    if !dependency.is_empty() && dependency.len() <= 256 {
                        report.fact(file, "USDA", "Declared dependency", json!(dependency));
                    }
                }
            }
        }
        let mut escaped = false;
        for ch in line.chars() {
            if escaped {
                escaped = false;
                continue;
            }
            match ch {
                '\\' if quoted => escaped = true,
                '"' => quoted = !quoted,
                '#' if !quoted => break,
                '{' if !quoted => depth = depth.saturating_add(1),
                '}' if !quoted => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
    }
    report.fact(file, "USDA", "Declared prims", json!(prims));
    Status::Partial
}

fn fbx_ascii(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    if bytes.len() > JSON_LIMIT {
        return Status::Limit;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Status::Malformed;
    };
    let mut entities = Vec::new();
    for line in text.lines().map(str::trim) {
        for kind in ["Model", "Geometry", "Material", "Texture", "AnimationStack"] {
            let Some(rest) = line
                .strip_prefix(kind)
                .and_then(|line| line.strip_prefix(':'))
            else {
                continue;
            };
            if entities.len() == MODEL_ITEMS {
                return Status::Limit;
            }
            if let Some((_, rest)) = rest.split_once('"')
                && let Some((name, _)) = rest.split_once('"')
            {
                entities.push(
                    json!({"type": kind, "name": name.chars().take(160).collect::<String>()}),
                );
            }
        }
    }
    report.fact(file, "FBX", "Declared objects", json!(entities));
    Status::Partial
}

fn fbx_binary(report: &mut Intelligence, file: &str, bytes: &[u8]) -> Status {
    let Some(version) = le::<4>(bytes, crate::assets::FBX_BINARY.len()).map(u32::from_le_bytes)
    else {
        return Status::Malformed;
    };
    let mut tree = Fbx {
        bytes,
        wide: version >= 7500,
        visited: 0,
        entities: vec![],
        vertices: 0,
    };
    let mut offset = crate::assets::FBX_BINARY.len() + 4;
    let mut status = Status::Partial;
    while let Ok(Some(end)) = tree.node(offset, bytes.len(), 0) {
        offset = end;
        if tree.visited >= 4096 || tree.entities.len() >= MODEL_ITEMS {
            status = Status::Limit;
            break;
        }
    }
    report.fact(file, "FBX", "Declared objects", json!(tree.entities));
    report.metric(file, "FBX", "Declared mesh vertices", json!(tree.vertices));
    status
}

struct Fbx<'a> {
    bytes: &'a [u8],
    wide: bool,
    visited: usize,
    entities: Vec<Value>,
    vertices: u64,
}

impl Fbx<'_> {
    fn header_value(&self, offset: usize) -> Option<usize> {
        if self.wide {
            usize::try_from(u64::from_le_bytes(le(self.bytes, offset)?)).ok()
        } else {
            Some(u32::from_le_bytes(le(self.bytes, offset)?) as usize)
        }
    }

    fn node(&mut self, start: usize, parent_end: usize, depth: usize) -> Result<Option<usize>, ()> {
        if depth >= 48 || self.visited >= 4096 {
            return Ok(None);
        }
        let stride = if self.wide { 8 } else { 4 };
        let end = self.header_value(start).ok_or(())?;
        if end == 0 {
            return Ok(None);
        }
        let count = self.header_value(start + stride).ok_or(())?;
        let size = self.header_value(start + 2 * stride).ok_or(())?;
        let name_length = usize::from(*self.bytes.get(start + 3 * stride).ok_or(())?);
        let name_start = start + 3 * stride + 1;
        let properties = name_start + name_length;
        let first_child = properties
            .checked_add(size)
            .filter(|offset| *offset <= end && end <= parent_end)
            .ok_or(())?;
        let name = self.bytes.get(name_start..properties).ok_or(())?;
        let data = self.bytes.get(properties..first_child).ok_or(())?;
        self.visited += 1;
        if count >= 2
            && matches!(
                name,
                b"Model" | b"Geometry" | b"Material" | b"Texture" | b"AnimationStack"
            )
            && data.first() == Some(&b'L')
            && data.get(9) == Some(&b'S')
            && let Some(length) = le::<4>(data, 10).map(u32::from_le_bytes)
            && let Some(text) = data.get(14..14 + length as usize)
            && self.entities.len() < MODEL_ITEMS
        {
            let text = text.split(|byte| *byte == 0).next().unwrap_or_default();
            self.entities
                .push(json!({"type": String::from_utf8_lossy(name),
                "name": String::from_utf8_lossy(text).chars().take(160).collect::<String>()}));
        }
        if name == b"Vertices"
            && matches!(data.first(), Some(b'd' | b'f'))
            && let Some(length) = le::<4>(data, 1).map(u32::from_le_bytes)
        {
            self.vertices += u64::from(length / 3);
        }
        let mut child = first_child;
        while child < end {
            let Some(next) = self.node(child, end, depth + 1)? else {
                break;
            };
            child = next;
        }
        Ok(Some(end))
    }
}
