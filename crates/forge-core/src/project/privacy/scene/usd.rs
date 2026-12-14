use std::{
    borrow::Cow,
    collections::BTreeMap,
    io::{Cursor, Read},
    path::Path,
    process::Stdio,
    time::Duration,
};

use serde::Deserialize;
use zip::{CompressionMethod, ZipArchive};

use super::{
    MAX_SOURCE,
    obj::{Geometry, polygon},
    schema::{Attribute, Material, Node, Primitive, Scene, Shape},
};
use crate::{
    Error, Result,
    assets::usd_layer,
    local_tool::{Scratch, ToolOutput, executable, run_bounded},
};

const MAX_ARRAY: usize = 1_200_000;
const MAX_NODES: usize = 256;
const MAX_FACE_CORNERS: usize = 32;
const LAYER_READER: &str = include_str!("usd_layer.py");

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_SCENE_UNSUPPORTED",
        "The USD is outside the verified single-layer static polygon profile",
    )
}

pub(super) fn read(
    source: &[u8],
    check: &mut impl FnMut() -> Result<()>,
) -> Result<(Scene, Vec<u8>)> {
    if source.len() as u64 > MAX_SOURCE {
        return Err(Error::Limit);
    }
    let layer = layer_bytes(source, check)?;
    let staged_name = match usd_layer(&layer) {
        Some("USDA") => "input.usda",
        Some("USDC") => "input.usdc",
        _ => return Err(unsupported()),
    };
    let python = executable("FORGE_METADATA_USD_PYTHON", "usd-python").ok_or(Error::Link(
        "OPENUSD_COMPONENT_REQUIRED",
        "Install Binary USD support in Settings → Components to verify this USD scene",
    ))?;
    let work = Scratch::new(staged_name, &layer)?;
    let result = run_bounded(
        &python,
        &work.directory,
        &["-I", "-c", LAYER_READER, staged_name],
        Stdio::null(),
        (Duration::from_secs(25), 24 * 1024 * 1024),
        check,
    )?;
    let projection = match result {
        ToolOutput::Complete(bytes) => serde_json::from_slice::<Option<Layer>>(&bytes)
            .map_err(|_| unsupported())?
            .ok_or(Error::Limit)?,
        ToolOutput::OutputLimit | ToolOutput::TimedOut => return Err(Error::Limit),
        ToolOutput::Failed => return Err(unsupported()),
    };
    projection.encode(check)
}

fn layer_bytes<'a>(
    source: &'a [u8],
    check: &mut impl FnMut() -> Result<()>,
) -> Result<Cow<'a, [u8]>> {
    if !source.starts_with(b"PK\x03\x04") {
        return Ok(Cow::Borrowed(source));
    }
    let mut zip = ZipArchive::new(Cursor::new(source)).map_err(|_| unsupported())?;
    if zip.len() != 1 {
        return Err(unsupported());
    }
    let mut root = zip.by_index(0).map_err(|_| unsupported())?;
    let name = std::str::from_utf8(root.name_raw()).map_err(|_| unsupported())?;
    let extension = Path::new(name)
        .extension()
        .and_then(|part| part.to_str())
        .ok_or_else(unsupported)?
        .to_ascii_lowercase();
    let local_name_len = source
        .get(26..28)
        .map(|field| u16::from_le_bytes([field[0], field[1]]) as usize)
        .ok_or_else(unsupported)?;
    let local_extra_len = source
        .get(28..30)
        .map(|field| u16::from_le_bytes([field[0], field[1]]) as usize)
        .ok_or_else(unsupported)?;
    let data_start = 30 + local_name_len + local_extra_len;
    let size = root.size();
    if size > MAX_SOURCE {
        return Err(Error::Limit);
    }
    if !matches!(extension.as_str(), "usd" | "usda" | "usdc")
        || name.contains(['\\', ':', '[', ']'])
        || root.enclosed_name().is_none()
        || root.is_dir()
        || root.is_symlink()
        || root.encrypted()
        || root.compression() != CompressionMethod::Stored
        || root.compressed_size() != size
        || source.get(30..30 + local_name_len) != Some(name.as_bytes())
        || root.data_start() != Some(data_start as u64)
        || !data_start.is_multiple_of(64)
    {
        return Err(unsupported());
    }
    let mut bytes = Vec::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        check()?;
        let count = root.read(&mut buffer).map_err(|_| unsupported())?;
        if count == 0 {
            break;
        }
        bytes.extend_from_slice(&buffer[..count]);
        if bytes.len() as u64 > size {
            return Err(unsupported());
        }
    }
    if bytes.len() as u64 != size
        || !matches!(
            (extension.as_str(), usd_layer(&bytes)),
            ("usd" | "usda", Some("USDA")) | ("usd" | "usdc", Some("USDC"))
        )
    {
        return Err(unsupported());
    }
    Ok(Cow::Owned(bytes))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Layer {
    up: Axis,
    scale: f32,
    nodes: Vec<Prim>,
}

#[derive(Deserialize)]
enum Axis {
    Y,
    Z,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prim {
    parent: Option<usize>,
    matrix: Option<[f32; 16]>,
    mesh: Option<Mesh>,
}

impl Layer {
    fn encode(self, check: &mut impl FnMut() -> Result<()>) -> Result<(Scene, Vec<u8>)> {
        if self.nodes.len() > MAX_NODES {
            return Err(Error::Limit);
        }
        if !(1e-9..=1e9).contains(&self.scale) {
            return Err(unsupported());
        }
        let mut children = vec![Vec::new(); self.nodes.len()];
        let mut roots = Vec::new();
        for (index, node) in self.nodes.iter().enumerate() {
            match node.parent {
                Some(parent) if parent < index => children[parent].push(index),
                Some(_) => return Err(unsupported()),
                None => roots.push(index),
            }
        }
        let mut geometry = Geometry::default();
        let mut polygons = polygon::Budget::default();
        let mut primitives = Vec::new();
        let mut nodes = Vec::new();
        let mut materials = Vec::new();
        let mut sides = BTreeMap::new();
        for (prim, children) in self.nodes.into_iter().zip(children) {
            check()?;
            if let Some(matrix) = prim.matrix {
                validate_matrix(matrix)?;
            }
            let mesh = if let Some(mesh) = prim.mesh {
                let material = *sides.entry(mesh.double_sided).or_insert_with(|| {
                    let index = materials.len();
                    materials.push(Material::geometry(mesh.double_sided));
                    index
                });
                let index = primitives.len();
                primitives.push(mesh.encode(&mut geometry, &mut polygons, material, check)?);
                Some(index)
            } else {
                None
            };
            nodes.push(Node::with_matrix(mesh, children, prim.matrix));
        }
        if primitives.is_empty() {
            return Err(unsupported());
        }
        let scale = self.scale;
        let basis = match self.up {
            Axis::Y if scale == 1.0 => None,
            Axis::Y => Some([
                scale, 0.0, 0.0, 0.0, 0.0, scale, 0.0, 0.0, 0.0, 0.0, scale, 0.0, 0.0, 0.0, 0.0,
                1.0,
            ]),
            Axis::Z => Some([
                scale, 0.0, 0.0, 0.0, 0.0, 0.0, -scale, 0.0, 0.0, scale, 0.0, 0.0, 0.0, 0.0, 0.0,
                1.0,
            ]),
        };
        if let Some(basis) = basis {
            let index = nodes.len();
            nodes.push(Node::basis(roots, basis));
            roots = vec![index];
        }
        let mut scene = Scene::from_static_meshes(
            primitives,
            geometry.accessors,
            geometry.views,
            geometry.bytes.len(),
            materials,
        );
        scene.set_graph(nodes, roots);
        Ok((scene, geometry.bytes))
    }
}

fn validate_matrix(matrix: [f32; 16]) -> Result<()> {
    if !matrix.iter().all(|value| value.is_finite())
        || [matrix[3], matrix[7], matrix[11], matrix[15]] != [0.0, 0.0, 0.0, 1.0]
    {
        return Err(unsupported());
    }
    let mut axes = [
        [matrix[0], matrix[1], matrix[2]],
        [matrix[4], matrix[5], matrix[6]],
        [matrix[8], matrix[9], matrix[10]],
    ]
    .map(|axis| axis.map(f64::from));
    let dot = |left: [f64; 3], right: [f64; 3]| {
        left.into_iter().zip(right).map(|(a, b)| a * b).sum::<f64>()
    };
    for axis in &mut axes {
        let norm = dot(*axis, *axis).sqrt();
        if !(1e-9..=1e9).contains(&norm) {
            return Err(unsupported());
        }
        *axis = axis.map(|value| value / norm);
    }
    let [x, y, z] = axes;
    let cross = [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
    ];
    if dot(x, y).abs() > 1e-6
        || dot(x, z).abs() > 1e-6
        || dot(y, z).abs() > 1e-6
        || (dot(cross, z) - 1.0).abs() > 1e-6
    {
        return Err(unsupported());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Mesh {
    positions: Vec<[f32; 3]>,
    faces: Vec<usize>,
    corners: Vec<usize>,
    normals: Option<Channel<3>>,
    uv: Option<Channel<2>>,
    reverse: bool,
    double_sided: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Interpolation {
    Constant,
    Uniform,
    Varying,
    Vertex,
    FaceVarying,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, bound(deserialize = "[f32; D]: Deserialize<'de>"))]
struct Channel<const D: usize> {
    values: Vec<[f32; D]>,
    indices: Option<Vec<usize>>,
    interpolation: Interpolation,
}

impl<const D: usize> Channel<D> {
    fn validate(&self, points: usize, faces: usize, corners: usize) -> Result<()> {
        let count = match self.interpolation {
            Interpolation::Constant => 1,
            Interpolation::Uniform => faces,
            Interpolation::Varying | Interpolation::Vertex => points,
            Interpolation::FaceVarying => corners,
        };
        if self.values.len() > MAX_ARRAY {
            return Err(Error::Limit);
        }
        if self.values.iter().flatten().any(|value| !value.is_finite())
            || match &self.indices {
                Some(indices) => {
                    indices.len() != count
                        || indices.iter().any(|&index| index >= self.values.len())
                }
                None => self.values.len() != count,
            }
        {
            return Err(unsupported());
        }
        Ok(())
    }

    fn index(&self, point: usize, face: usize, corner: usize) -> usize {
        let index = match self.interpolation {
            Interpolation::Constant => 0,
            Interpolation::Uniform => face,
            Interpolation::Varying | Interpolation::Vertex => point,
            Interpolation::FaceVarying => corner,
        };
        self.indices
            .as_ref()
            .map_or(index, |indices| indices[index])
    }
}

impl Mesh {
    fn encode(
        mut self,
        geometry: &mut Geometry,
        polygons: &mut polygon::Budget,
        material: usize,
        check: &mut impl FnMut() -> Result<()>,
    ) -> Result<Primitive> {
        if self.positions.len() > MAX_ARRAY || self.corners.len() > MAX_ARRAY {
            return Err(Error::Limit);
        }
        if self
            .positions
            .iter()
            .flatten()
            .any(|value| !value.is_finite())
            || self
                .corners
                .iter()
                .any(|&index| index >= self.positions.len())
        {
            return Err(unsupported());
        }
        if let Some(normals) = &mut self.normals {
            normals.validate(self.positions.len(), self.faces.len(), self.corners.len())?;
            for normal in &mut normals.values {
                let wide = normal.map(f64::from);
                let norm = wide.iter().map(|value| value * value).sum::<f64>().sqrt();
                if norm == 0.0 {
                    return Err(unsupported());
                }
                *normal = wide.map(|value| (value / norm) as f32);
            }
        }
        if let Some(uv) = &mut self.uv {
            uv.validate(self.positions.len(), self.faces.len(), self.corners.len())?;
            for values in &mut uv.values {
                values[1] = (1.0 - f64::from(values[1])) as f32;
            }
        }
        let mut vertices = Vec::new();
        let mut ids = BTreeMap::new();
        let mut indices = Vec::new();
        let mut start = 0;
        for (face, &count) in self.faces.iter().enumerate() {
            if face.is_multiple_of(256) {
                check()?;
            }
            if count > MAX_FACE_CORNERS {
                return Err(Error::Limit);
            }
            if count < 3 {
                return Err(unsupported());
            }
            let end = start + count;
            let points = self.corners.get(start..end).ok_or_else(unsupported)?;
            let mut face_ids = Vec::with_capacity(count);
            for (offset, &point) in points.iter().enumerate() {
                let corner = start + offset;
                let normal = self
                    .normals
                    .as_ref()
                    .map(|channel| channel.index(point, face, corner));
                let uv = self
                    .uv
                    .as_ref()
                    .map(|channel| channel.index(point, face, corner));
                let key = (point, normal, uv);
                face_ids.push(*ids.entry(key).or_insert_with(|| {
                    let index = vertices.len() as u32;
                    vertices.push(key);
                    index
                }));
            }
            for mut triangle in
                polygon::triangulate(points.iter().map(|&i| self.positions[i]), polygons)?
            {
                if self.reverse {
                    triangle.swap(1, 2);
                }
                indices.extend(triangle.map(|offset| face_ids[offset]));
            }
            start = end;
        }
        if indices.is_empty() || start != self.corners.len() {
            return Err(unsupported());
        }
        let mut attributes = BTreeMap::new();
        attributes.insert(
            Attribute::Position,
            geometry.coordinates(
                vertices.iter().map(|&(point, _, _)| self.positions[point]),
                Shape::Vec3,
                true,
                check,
            )?,
        );
        if let Some(normals) = self.normals {
            let rows = vertices
                .iter()
                .map(|&(_, normal, _)| normals.values[normal.expect("checked normals")]);
            attributes.insert(
                Attribute::Normal,
                geometry.coordinates(rows, Shape::Vec3, false, check)?,
            );
        }
        if let Some(uv) = self.uv {
            let rows = vertices
                .iter()
                .map(|&(_, _, index)| uv.values[index.expect("checked UVs")]);
            attributes.insert(
                Attribute::TexCoord0,
                geometry.coordinates(rows, Shape::Vec2, false, check)?,
            );
        }
        let indices = geometry.faces(&indices, check)?;
        Ok(Primitive::triangles(attributes, indices, material))
    }
}
