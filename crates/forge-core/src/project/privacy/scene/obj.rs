mod material;
pub(super) mod polygon;

use std::collections::{BTreeMap, BTreeSet, btree_map::Entry};

use super::{
    MAX_OUTPUT, MAX_SOURCE,
    schema::{Accessor, Attribute, Primitive, Scene, SceneImage, Shape, View},
};
use crate::{Error, Result};
use material::{AssetLookup, Palette};

const MAX_ROWS: usize = 1_000_000;
const MAX_INDEX_COUNT: usize = 1_500_000;
const MAX_MESHES: usize = 256;
const MAX_FACE_VERTICES: usize = 32;
const MAX_LINE: usize = 8192;

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_OBJ_UNSUPPORTED",
        "The OBJ is outside the verified self-contained polygon profile",
    )
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
struct Corner {
    position: usize,
    texcoord: Option<usize>,
    normal: Option<usize>,
}

type Channels = (bool, bool);

impl Corner {
    fn channels(self) -> Channels {
        (self.texcoord.is_some(), self.normal.is_some())
    }
}

struct Section {
    channels: Channels,
    material: usize,
    vertex_ids: BTreeMap<Corner, u32>,
    vertices: Vec<Corner>,
    indices: Vec<u32>,
}

impl Section {
    fn new(channels: Channels, material: usize) -> Self {
        Self {
            channels,
            material,
            vertex_ids: BTreeMap::new(),
            vertices: Vec::new(),
            indices: Vec::new(),
        }
    }

    fn add(&mut self, corner: Corner) -> u32 {
        match self.vertex_ids.entry(corner) {
            Entry::Occupied(entry) => *entry.get(),
            Entry::Vacant(entry) => {
                let index = self.vertices.len() as u32;
                self.vertices.push(corner);
                entry.insert(index);
                index
            }
        }
    }
}

#[derive(Default)]
struct Obj {
    positions: Vec<[f32; 3]>,
    texcoords: Vec<[f32; 2]>,
    normals: Vec<[f32; 3]>,
    sections: Vec<Section>,
    new_section: bool,
    smoothing: bool,
    material: Option<String>,
    indices: usize,
    polygon_budget: polygon::Budget,
}

pub(super) fn read(
    source: &[u8],
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Scene, Vec<u8>)> {
    let (scene, geometry, _) = read_with(source, Palette::default(), checkpoint)?;
    Ok((scene, geometry))
}

pub(super) fn read_packaged<'a>(
    source: &[u8],
    path: &'a str,
    lookup: &'a AssetLookup<'a>,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Scene, Vec<u8>, BTreeSet<u32>)> {
    read_with(source, Palette::scoped(path, lookup), checkpoint)
}

fn read_with(
    source: &[u8],
    mut palette: Palette<'_>,
    checkpoint: &mut impl FnMut() -> Result<()>,
) -> Result<(Scene, Vec<u8>, BTreeSet<u32>)> {
    if source.len() as u64 > MAX_SOURCE {
        return Err(Error::Limit);
    }
    let source = std::str::from_utf8(source).map_err(|_| unsupported())?;
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    if source.contains('\0') {
        return Err(unsupported());
    }
    let mut model = Obj::default();
    for (index, line) in source.lines().enumerate() {
        if index % 256 == 0 {
            checkpoint()?;
        }
        if line.len() > MAX_LINE {
            return Err(Error::Limit);
        }
        model.record(line, &mut palette)?;
    }
    model.encode(palette, checkpoint)
}

impl Obj {
    fn record(&mut self, line: &str, palette: &mut Palette<'_>) -> Result<()> {
        let line = line.split_once('#').map_or(line, |(body, _)| body);
        if line
            .trim_end_matches(|ch: char| ch.is_ascii_whitespace())
            .ends_with('\\')
            || line.chars().any(|ch| ch.is_control() && ch != '\t')
        {
            return Err(unsupported());
        }
        let mut fields = line.split_ascii_whitespace();
        let Some(token) = fields.next() else {
            return Ok(());
        };
        match token {
            "v" => {
                let position = vector::<3>(&mut fields)?;
                if fields.next().map(value).transpose()?.unwrap_or(1.0) != 1.0 {
                    return Err(unsupported());
                }
                push(&mut self.positions, position, fields)
            }
            "vt" => {
                let u = value(fields.next().ok_or_else(unsupported)?)?;
                let v = fields.next().map(value).transpose()?.unwrap_or(0.0);
                if fields.next().map(value).transpose()?.unwrap_or(0.0) != 0.0 {
                    return Err(unsupported());
                }
                push(
                    &mut self.texcoords,
                    [u, (1.0_f64 - f64::from(v)) as f32],
                    fields,
                )
            }
            "vn" => {
                let normal = vector::<3>(&mut fields)?.map(f64::from);
                let length = normal
                    .iter()
                    .map(|coordinate| coordinate * coordinate)
                    .sum::<f64>()
                    .sqrt();
                if length == 0.0 {
                    return Err(unsupported());
                }
                push(
                    &mut self.normals,
                    normal.map(|coordinate| (coordinate / length) as f32),
                    fields,
                )
            }
            "o" | "g" => {
                self.new_section = true;
                Ok(())
            }
            "s" => {
                self.smoothing = match fields.next() {
                    Some("off" | "0") => false,
                    Some("on") => true,
                    Some(value) if value.parse::<u32>().is_ok_and(|group| group > 0) => true,
                    _ => return Err(unsupported()),
                };
                if fields.next().is_some() {
                    return Err(unsupported());
                }
                Ok(())
            }
            "mtllib" => palette.add_libraries(line.trim_ascii_start().trim_start_matches("mtllib")),
            "usemtl" => {
                self.material =
                    Some(palette.select(line.trim_ascii_start().trim_start_matches("usemtl"))?);
                Ok(())
            }
            "f" => self.face(fields, palette),
            _ => Err(unsupported()),
        }
    }

    fn corner(&self, field: &str) -> Result<Corner> {
        let mut refs = field.split('/');
        let position = index(refs.next().ok_or_else(unsupported)?, self.positions.len())?;
        let texture = refs.next();
        let normal = refs.next();
        if refs.next().is_some()
            || normal.is_some_and(str::is_empty)
            || texture == Some("") && normal.is_none()
        {
            return Err(unsupported());
        }
        Ok(Corner {
            position,
            texcoord: texture
                .filter(|part| !part.is_empty())
                .map(|part| index(part, self.texcoords.len()))
                .transpose()?,
            normal: normal
                .map(|part| index(part, self.normals.len()))
                .transpose()?,
        })
    }

    fn face<'a>(
        &mut self,
        fields: impl Iterator<Item = &'a str>,
        palette: &mut Palette<'_>,
    ) -> Result<()> {
        let corners = fields
            .take(MAX_FACE_VERTICES + 1)
            .map(|field| self.corner(field))
            .collect::<Result<Vec<_>>>()?;
        if corners.len() > MAX_FACE_VERTICES {
            return Err(Error::Limit);
        }
        if corners.len() < 3 {
            return Err(unsupported());
        }
        let channels = corners[0].channels();
        if self.smoothing && !channels.1
            || corners.iter().any(|corner| corner.channels() != channels)
        {
            return Err(unsupported());
        }
        let count = (corners.len() - 2) * 3;
        self.indices += count;
        if self.indices > MAX_INDEX_COUNT {
            return Err(Error::Limit);
        }
        let positions = corners.iter().map(|corner| self.positions[corner.position]);
        let triangles = polygon::triangulate(positions, &mut self.polygon_budget)?;
        let material = palette.bind(self.material.as_ref(), channels.0)?;
        if self.new_section
            || self
                .sections
                .last()
                .is_none_or(|section| section.channels != channels || section.material != material)
        {
            if self.sections.len() == MAX_MESHES {
                return Err(Error::Limit);
            }
            self.sections.push(Section::new(channels, material));
            self.new_section = false;
        }
        let section = self.sections.last_mut().ok_or_else(unsupported)?;
        let vertex_ids = corners
            .into_iter()
            .map(|corner| section.add(corner))
            .collect::<Vec<_>>();
        section.indices.extend(
            triangles
                .into_iter()
                .flatten()
                .map(|index| vertex_ids[index]),
        );
        Ok(())
    }

    fn encode(
        self,
        palette: Palette<'_>,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<(Scene, Vec<u8>, BTreeSet<u32>)> {
        if self.sections.is_empty() {
            return Err(unsupported());
        }
        let mut geometry = Geometry::default();
        let mut meshes = Vec::new();
        for section in self.sections {
            checkpoint()?;
            let mut attributes = BTreeMap::new();
            let positions = section
                .vertices
                .iter()
                .map(|corner| self.positions[corner.position]);
            attributes.insert(
                Attribute::Position,
                geometry.coordinates(positions, Shape::Vec3, true, checkpoint)?,
            );
            if section.channels.0 {
                let texture = section
                    .vertices
                    .iter()
                    .map(|corner| self.texcoords[corner.texcoord.expect("validated face UV")]);
                attributes.insert(
                    Attribute::TexCoord0,
                    geometry.coordinates(texture, Shape::Vec2, false, checkpoint)?,
                );
            }
            if section.channels.1 {
                let normals = section
                    .vertices
                    .iter()
                    .map(|corner| self.normals[corner.normal.expect("validated face normal")]);
                attributes.insert(
                    Attribute::Normal,
                    geometry.coordinates(normals, Shape::Vec3, false, checkpoint)?,
                );
            }
            let indices = geometry.faces(&section.indices, checkpoint)?;
            meshes.push(Primitive::triangles(attributes, indices, section.material));
        }
        let mut images = Vec::new();
        for image in palette.images {
            checkpoint()?;
            let start = geometry.bytes.len().next_multiple_of(4);
            if start + image.bytes.len() > MAX_OUTPUT {
                return Err(Error::Limit);
            }
            geometry.bytes.resize(start, 0);
            geometry.bytes.extend(image.bytes);
            let index = geometry.view(start, None);
            images.push(SceneImage {
                uri: None,
                buffer_view: Some(index),
                mime_type: Some(image.mime.into()),
            });
        }
        let mut scene = Scene::from_static_meshes(
            meshes,
            geometry.accessors,
            geometry.views,
            geometry.bytes.len(),
            palette.materials,
        );
        scene.images = images;
        scene.textures = palette.textures;
        scene.samplers = palette.samplers;
        Ok((scene, geometry.bytes, palette.consumed))
    }
}

fn value(field: &str) -> Result<f32> {
    let number = field.parse::<f32>().map_err(|_| unsupported())?;
    if !number.is_finite() {
        return Err(unsupported());
    }
    Ok(if number == 0.0 { 0.0 } else { number })
}

fn vector<const N: usize>(fields: &mut std::str::SplitAsciiWhitespace<'_>) -> Result<[f32; N]> {
    let mut values = [0.0; N];
    for component in &mut values {
        *component = value(fields.next().ok_or_else(unsupported)?)?;
    }
    Ok(values)
}

fn push<T>(rows: &mut Vec<T>, item: T, mut rest: std::str::SplitAsciiWhitespace<'_>) -> Result<()> {
    if rest.next().is_some() {
        return Err(unsupported());
    }
    if rows.len() == MAX_ROWS {
        return Err(Error::Limit);
    }
    rows.push(item);
    Ok(())
}

fn index(part: &str, count: usize) -> Result<usize> {
    let ordinal = part.parse::<i64>().map_err(|_| unsupported())?;
    let index = if ordinal > 0 {
        ordinal - 1
    } else if ordinal < 0 {
        count as i64 + ordinal
    } else {
        -1
    };
    usize::try_from(index)
        .ok()
        .filter(|&index| index < count)
        .ok_or_else(unsupported)
}

#[derive(Default)]
pub(super) struct Geometry {
    pub(super) bytes: Vec<u8>,
    pub(super) accessors: Vec<Accessor>,
    pub(super) views: Vec<View>,
}

impl Geometry {
    pub(super) fn coordinates<const N: usize>(
        &mut self,
        rows: impl ExactSizeIterator<Item = [f32; N]>,
        shape: Shape,
        bounds: bool,
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<usize> {
        let count = rows.len();
        let start = self.bytes.len();
        if start + count * N * 4 > MAX_OUTPUT {
            return Err(Error::Limit);
        }
        let mut min = [f64::INFINITY; N];
        let mut max = [f64::NEG_INFINITY; N];
        for (index, row) in rows.enumerate() {
            if index % 4096 == 0 {
                checkpoint()?;
            }
            for (component, value) in row.into_iter().enumerate() {
                self.bytes.extend(value.to_le_bytes());
                min[component] = min[component].min(f64::from(value));
                max[component] = max[component].max(f64::from(value));
            }
        }
        let index = self.view(start, Some(34962));
        self.accessors.push(Accessor {
            buffer_view: index,
            byte_offset: 0,
            component_type: 5126,
            normalized: false,
            count,
            shape,
            min: bounds.then(|| min.to_vec()),
            max: bounds.then(|| max.to_vec()),
        });
        Ok(index)
    }

    pub(super) fn faces(
        &mut self,
        indices: &[u32],
        checkpoint: &mut impl FnMut() -> Result<()>,
    ) -> Result<usize> {
        let start = self.bytes.len();
        if start + indices.len() * 4 > MAX_OUTPUT {
            return Err(Error::Limit);
        }
        for chunk in indices.chunks(4096) {
            checkpoint()?;
            for index in chunk {
                self.bytes.extend(index.to_le_bytes());
            }
        }
        let index = self.view(start, Some(34963));
        self.accessors.push(Accessor {
            buffer_view: index,
            byte_offset: 0,
            component_type: 5125,
            normalized: false,
            count: indices.len(),
            shape: Shape::Scalar,
            min: None,
            max: None,
        });
        Ok(index)
    }

    fn view(&mut self, start: usize, target: Option<u32>) -> usize {
        let index = self.views.len();
        self.views.push(View {
            buffer: 0,
            byte_offset: start,
            byte_length: self.bytes.len() - start,
            byte_stride: None,
            target,
        });
        index
    }
}
