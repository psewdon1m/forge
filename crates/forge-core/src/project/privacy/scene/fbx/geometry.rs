use std::collections::{BTreeMap, BTreeSet};

use super::{Error, Result, binary::Node, geometry_properties, unsupported};
use crate::project::privacy::scene::{
    obj::{Geometry, polygon},
    schema::{Attribute, Primitive, Shape},
};

const MAX_FACE_CORNERS: usize = 32;
const MAX_CORNERS: usize = 1_000_000;

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
struct Vertex {
    position: usize,
    normal: Option<usize>,
    uv: Option<usize>,
}

pub(super) fn read(
    source: &Node<'_>,
    output: &mut Geometry,
    material: usize,
    budget: &mut usize,
    polygons: &mut polygon::Budget,
    check: &mut impl FnMut() -> Result<()>,
) -> Result<Primitive> {
    source.names(&[
        b"Properties70",
        b"GeometryVersion",
        b"Vertices",
        b"PolygonVertexIndex",
        b"Edges",
        b"LayerElementNormal",
        b"LayerElementUV",
        b"Layer",
    ])?;
    geometry_properties(source)?;
    let positions = floats::<3>(source.required(b"Vertices")?, budget)?;
    let corners = source
        .required(b"PolygonVertexIndex")?
        .array()?
        .integer(budget)?;
    if corners.len() > MAX_CORNERS || positions.len() > MAX_CORNERS {
        return Err(Error::Limit);
    }
    let faces = corners.iter().filter(|&&index| index < 0).count();
    if faces == 0 || corners.last().is_none_or(|&value| value >= 0) {
        return Err(unsupported());
    }
    if let Some(edges) = source.one(b"Edges")? {
        for edge in edges.array()?.integer(budget)? {
            if usize::try_from(edge)
                .ok()
                .is_none_or(|edge| edge >= corners.len())
            {
                return Err(unsupported());
            }
        }
    }
    let counts = Counts {
        positions: positions.len(),
        faces,
        corners: corners.len(),
    };
    let normal_node = source.one(b"LayerElementNormal")?;
    let uv_node = source.one(b"LayerElementUV")?;
    check_layer(
        source.one(b"Layer")?,
        normal_node.is_some(),
        uv_node.is_some(),
    )?;
    let mut normals = normal_node
        .map(|node| Channel::<3>::read(node, b"Normals", b"NormalsIndex", counts, budget))
        .transpose()?;
    if let Some(normals) = &mut normals {
        for row in &mut normals.rows {
            let normal = row.map(f64::from);
            let magnitude = normal.iter().map(|value| value * value).sum::<f64>().sqrt();
            if magnitude == 0.0 {
                return Err(unsupported());
            }
            *row = normal.map(|value| (value / magnitude) as f32);
        }
    }
    let mut uv = uv_node
        .map(|node| Channel::<2>::read(node, b"UV", b"UVIndex", counts, budget))
        .transpose()?;
    if let Some(uv) = &mut uv {
        for row in &mut uv.rows {
            row[1] = (1.0 - f64::from(row[1])) as f32;
        }
    }

    let mut ids = BTreeMap::new();
    let mut vertices = Vec::new();
    let mut triangle_ids = Vec::new();
    let mut flat = BTreeSet::new();
    let mut face = Vec::new();
    let mut face_index = 0;
    for (corner, encoded) in corners.into_iter().enumerate() {
        if corner.is_multiple_of(1024) {
            check()?;
        }
        if face.len() == MAX_FACE_CORNERS {
            return Err(Error::Limit);
        }
        let position = usize::try_from(if encoded < 0 { !encoded } else { encoded })
            .map_err(|_| unsupported())?;
        if position >= positions.len() || normals.is_none() && !flat.insert(position) {
            return Err(unsupported());
        }
        let normal = normals
            .as_ref()
            .map(|channel| channel.index(position, face_index, corner))
            .transpose()?;
        let uv = uv
            .as_ref()
            .map(|channel| channel.index(position, face_index, corner))
            .transpose()?;
        let vertex = Vertex {
            position,
            normal,
            uv,
        };
        let id = *ids.entry(vertex).or_insert_with(|| {
            let id = vertices.len() as u32;
            vertices.push(vertex);
            id
        });
        face.push((position, id));
        if encoded < 0 {
            if face.len() < 3 {
                return Err(unsupported());
            }
            for triangle in polygon::triangulate(
                face.iter().map(|&(position, _)| positions[position]),
                polygons,
            )? {
                triangle_ids.extend(triangle.map(|index| face[index].1));
            }
            face.clear();
            face_index += 1;
        }
    }
    let mut attributes = BTreeMap::new();
    attributes.insert(
        Attribute::Position,
        output.coordinates(
            vertices.iter().map(|vertex| positions[vertex.position]),
            Shape::Vec3,
            true,
            check,
        )?,
    );
    if let Some(normals) = normals {
        attributes.insert(
            Attribute::Normal,
            output.coordinates(
                vertices
                    .iter()
                    .map(|vertex| normals.rows[vertex.normal.expect("bound FBX normal")]),
                Shape::Vec3,
                false,
                check,
            )?,
        );
    }
    if let Some(uv) = uv {
        attributes.insert(
            Attribute::TexCoord0,
            output.coordinates(
                vertices
                    .iter()
                    .map(|vertex| uv.rows[vertex.uv.expect("bound FBX texture coordinate")]),
                Shape::Vec2,
                false,
                check,
            )?,
        );
    }
    Ok(Primitive::triangles(
        attributes,
        output.faces(&triangle_ids, check)?,
        material,
    ))
}

fn floats<const N: usize>(node: &Node<'_>, budget: &mut usize) -> Result<Vec<[f32; N]>> {
    let values = node.array()?.floats(budget)?;
    if values.is_empty() || !values.len().is_multiple_of(N) {
        return Err(unsupported());
    }
    Ok(values
        .chunks_exact(N)
        .map(|row| row.try_into().unwrap())
        .collect())
}

fn check_layer(layer: Option<&Node<'_>>, normal: bool, uv: bool) -> Result<()> {
    let mut seen = [false; 2];
    if let Some(layer) = layer {
        layer.names(&[b"Version", b"LayerElement"])?;
        if layer.values.len() != 1 || layer.values[0].int()? != 0 {
            return Err(unsupported());
        }
        for element in layer
            .children
            .iter()
            .filter(|node| node.name == b"LayerElement")
        {
            element.names(&[b"Type", b"TypedIndex"])?;
            if element.required(b"TypedIndex")?.integer()? != 0 {
                return Err(unsupported());
            }
            let slot = match element.required(b"Type")?.string()? {
                b"LayerElementNormal" => 0,
                b"LayerElementUV" => 1,
                _ => return Err(unsupported()),
            };
            if std::mem::replace(&mut seen[slot], true) {
                return Err(unsupported());
            }
        }
    }
    if seen != [normal, uv] {
        return Err(unsupported());
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Counts {
    positions: usize,
    faces: usize,
    corners: usize,
}

enum Mapping {
    Position,
    Face,
    Corner,
    All,
}

struct Channel<const N: usize> {
    rows: Vec<[f32; N]>,
    indices: Option<Vec<usize>>,
    mapping: Mapping,
}

impl<const N: usize> Channel<N> {
    fn read(
        node: &Node<'_>,
        rows: &[u8],
        indices: &[u8],
        counts: Counts,
        budget: &mut usize,
    ) -> Result<Self> {
        node.names(&[
            b"Version",
            b"Name",
            b"MappingInformationType",
            b"ReferenceInformationType",
            rows,
            indices,
        ])?;
        if node.values.len() != 1 || node.values[0].int()? != 0 {
            return Err(unsupported());
        }
        let (mapping, size) = match node.required(b"MappingInformationType")?.string()? {
            b"ByVertice" | b"ByVertex" => (Mapping::Position, counts.positions),
            b"ByPolygon" => (Mapping::Face, counts.faces),
            b"ByPolygonVertex" => (Mapping::Corner, counts.corners),
            b"AllSame" => (Mapping::All, 1),
            _ => return Err(unsupported()),
        };
        let rows = floats(node.required(rows)?, budget)?;
        let index_source = node.one(indices)?;
        let indices = match (
            node.required(b"ReferenceInformationType")?.string()?,
            index_source,
        ) {
            (b"Direct", None) if rows.len() == size => None,
            (b"IndexToDirect", Some(source)) => {
                let values = source.array()?.integer(budget)?;
                if values.len() != size {
                    return Err(unsupported());
                }
                Some(
                    values
                        .into_iter()
                        .map(|value| {
                            usize::try_from(value)
                                .ok()
                                .filter(|&raw| raw < rows.len())
                                .ok_or_else(unsupported)
                        })
                        .collect::<Result<Vec<_>>>()?,
                )
            }
            _ => return Err(unsupported()),
        };
        Ok(Self {
            rows,
            indices,
            mapping,
        })
    }

    fn index(&self, position: usize, face: usize, corner: usize) -> Result<usize> {
        let index = match self.mapping {
            Mapping::Position => position,
            Mapping::Face => face,
            Mapping::Corner => corner,
            Mapping::All => 0,
        };
        self.indices.as_ref().map_or(Ok(index), |indices| {
            indices.get(index).copied().ok_or_else(unsupported)
        })
    }
}
