use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{Result, unsupported};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Scene {
    pub asset: Asset,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene: Option<usize>,
    pub scenes: Vec<Roots>,
    pub nodes: Vec<Node>,
    pub meshes: Vec<Mesh>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub materials: Vec<Material>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub samplers: Vec<Sampler>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub textures: Vec<Texture>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<SceneImage>,
    pub accessors: Vec<Accessor>,
    pub buffer_views: Vec<View>,
    pub buffers: Vec<Buffer>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Asset {
    pub version: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Roots {
    nodes: Vec<usize>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Node {
    #[serde(skip_serializing_if = "Option::is_none")]
    mesh: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    children: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    matrix: Option<[f32; 16]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rotation: Option<[f32; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    translation: Option<[f32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scale: Option<[f32; 3]>,
}

impl Node {
    pub(super) fn transformed(
        mesh: Option<usize>,
        children: Vec<usize>,
        translation: [f32; 3],
        rotation: [f32; 4],
        scale: [f32; 3],
    ) -> Self {
        Self {
            mesh,
            children,
            matrix: None,
            rotation: (rotation != [0.0, 0.0, 0.0, 1.0]).then_some(rotation),
            translation: (translation != [0.0; 3]).then_some(translation),
            scale: (scale != [1.0; 3]).then_some(scale),
        }
    }

    pub(super) fn basis(children: Vec<usize>, matrix: [f32; 16]) -> Self {
        Self::with_matrix(None, children, Some(matrix))
    }

    pub(super) fn with_matrix(
        mesh: Option<usize>,
        children: Vec<usize>,
        matrix: Option<[f32; 16]>,
    ) -> Self {
        Self {
            mesh,
            children,
            matrix,
            rotation: None,
            translation: None,
            scale: None,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Mesh {
    primitives: Vec<Primitive>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Primitive {
    attributes: BTreeMap<Attribute, usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    indices: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<u8>,
}

impl Primitive {
    pub(super) fn triangles(
        attributes: BTreeMap<Attribute, usize>,
        indices: usize,
        material: usize,
    ) -> Self {
        Self {
            attributes,
            indices: Some(indices),
            material: Some(material),
            mode: None,
        }
    }
}

#[derive(Clone, Copy, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(super) enum Attribute {
    Position,
    Normal,
    Tangent,
    #[serde(rename = "TEXCOORD_0")]
    TexCoord0,
    #[serde(rename = "TEXCOORD_1")]
    TexCoord1,
    #[serde(rename = "COLOR_0")]
    Color0,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Material {
    #[serde(skip_serializing_if = "Option::is_none")]
    pbr_metallic_roughness: Option<Pbr>,
    #[serde(skip_serializing_if = "Option::is_none")]
    normal_texture: Option<NormalTexture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    occlusion_texture: Option<OcclusionTexture>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emissive_texture: Option<TextureInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emissive_factor: Option<[f32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alpha_mode: Option<AlphaMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alpha_cutoff: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    double_sided: Option<bool>,
}

impl Material {
    pub(super) fn matte(diffuse: Option<[f32; 3]>, texture: Option<usize>) -> Self {
        Self {
            pbr_metallic_roughness: Some(Pbr {
                base_color_factor: diffuse.map(|[r, g, b]| [r, g, b, 1.0]),
                base_color_texture: texture.map(|index| TextureInfo {
                    index,
                    tex_coord: None,
                }),
                metallic_factor: Some(0.0),
                roughness_factor: Some(1.0),
                metallic_roughness_texture: None,
            }),
            normal_texture: None,
            occlusion_texture: None,
            emissive_texture: None,
            emissive_factor: None,
            alpha_mode: None,
            alpha_cutoff: None,
            double_sided: None,
        }
    }

    pub(super) fn geometry(double_sided: bool) -> Self {
        let mut material = Self::matte(None, None);
        material.double_sided = double_sided.then_some(true);
        material
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum AlphaMode {
    Opaque,
    Mask,
    Blend,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pbr {
    #[serde(skip_serializing_if = "Option::is_none")]
    base_color_factor: Option<[f32; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base_color_texture: Option<TextureInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metallic_factor: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    roughness_factor: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metallic_roughness_texture: Option<TextureInfo>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TextureInfo {
    index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    tex_coord: Option<usize>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NormalTexture {
    index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    tex_coord: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scale: Option<f32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OcclusionTexture {
    index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    tex_coord: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    strength: Option<f32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Sampler {
    #[serde(skip_serializing_if = "Option::is_none")]
    mag_filter: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min_filter: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wrap_s: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wrap_t: Option<u32>,
}

impl Sampler {
    pub(super) fn clamped() -> Self {
        Self {
            mag_filter: None,
            min_filter: None,
            wrap_s: Some(33071),
            wrap_t: Some(33071),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Texture {
    #[serde(skip_serializing_if = "Option::is_none")]
    sampler: Option<usize>,
    source: usize,
}

impl Texture {
    pub(super) fn with_image(source: usize, sampler: Option<usize>) -> Self {
        Self { sampler, source }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SceneImage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buffer_view: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum Shape {
    Scalar,
    Vec2,
    Vec3,
    Vec4,
}

impl Shape {
    pub(super) fn length(self) -> usize {
        match self {
            Self::Scalar => 1,
            Self::Vec2 => 2,
            Self::Vec3 => 3,
            Self::Vec4 => 4,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Accessor {
    pub buffer_view: usize,
    #[serde(default)]
    pub byte_offset: usize,
    pub component_type: u16,
    #[serde(default)]
    pub normalized: bool,
    pub count: usize,
    #[serde(rename = "type")]
    pub shape: Shape,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<Vec<f64>>,
}

impl Accessor {
    pub(super) fn component_size(&self) -> Result<usize> {
        match self.component_type {
            5121 => Ok(1),
            5123 => Ok(2),
            5125 | 5126 => Ok(4),
            _ => Err(unsupported()),
        }
    }

    pub(super) fn target(&self, attribute: Option<Attribute>) -> Result<u32> {
        use Attribute::*;
        use Shape::*;
        let shape = match attribute {
            Some(Position | Normal) => {
                self.shape == Vec3 && self.component_type == 5126 && !self.normalized
            }
            Some(Tangent) => self.shape == Vec4 && self.component_type == 5126 && !self.normalized,
            Some(TexCoord0 | TexCoord1) => self.shape == Vec2 && self.normalizable(),
            Some(Color0) => matches!(self.shape, Vec3 | Vec4) && self.normalizable(),
            None => {
                self.shape == Scalar
                    && matches!(self.component_type, 5121 | 5123 | 5125)
                    && !self.normalized
            }
        };
        if !shape
            || self.count == 0
            || self.count > 2_000_000
            || (attribute == Some(Position) && (self.min.is_none() || self.max.is_none()))
        {
            return Err(unsupported());
        }
        Ok(if attribute.is_some() { 34962 } else { 34963 })
    }

    fn normalizable(&self) -> bool {
        matches!(
            (self.component_type, self.normalized),
            (5126, false) | (5121 | 5123, true)
        )
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct View {
    pub buffer: usize,
    #[serde(default)]
    pub byte_offset: usize,
    pub byte_length: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub byte_stride: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<u32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Buffer {
    pub byte_length: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
}

pub(super) struct GeometryUse {
    pub attribute: Option<Attribute>,
    pub vertex_limit: usize,
}

impl Scene {
    pub(super) fn set_graph(&mut self, nodes: Vec<Node>, roots: Vec<usize>) {
        self.nodes = nodes;
        self.scenes = vec![Roots { nodes: roots }];
    }

    pub(super) fn from_static_meshes(
        meshes: Vec<Primitive>,
        accessors: Vec<Accessor>,
        buffer_views: Vec<View>,
        byte_length: usize,
        materials: Vec<Material>,
    ) -> Self {
        let mesh_count = meshes.len();
        Self {
            asset: Asset {
                version: "2.0".into(),
            },
            scene: Some(0),
            scenes: vec![Roots {
                nodes: (0..mesh_count).collect(),
            }],
            nodes: (0..mesh_count)
                .map(|mesh| Node {
                    mesh: Some(mesh),
                    children: Vec::new(),
                    matrix: None,
                    rotation: None,
                    translation: None,
                    scale: None,
                })
                .collect(),
            meshes: meshes
                .into_iter()
                .map(|primitive| Mesh {
                    primitives: vec![primitive],
                })
                .collect(),
            materials,
            samplers: Vec::new(),
            textures: Vec::new(),
            images: Vec::new(),
            accessors,
            buffer_views,
            buffers: vec![Buffer {
                byte_length,
                uri: None,
            }],
        }
    }

    pub(super) fn geometry(&self) -> Result<Vec<GeometryUse>> {
        let sizes = [
            self.scenes.len(),
            self.nodes.len(),
            self.meshes.len(),
            self.materials.len(),
            self.samplers.len(),
            self.textures.len(),
            self.images.len(),
            self.accessors.len(),
            self.buffer_views.len(),
            self.buffers.len(),
        ];
        if self.asset.version != "2.0"
            || sizes.iter().any(|&size| size > 1024)
            || self.images.len() > 32
            || self.meshes.is_empty()
            || self.scene.is_some_and(|scene| scene >= self.scenes.len())
        {
            return Err(unsupported());
        }
        self.hierarchy()?;
        self.texture_graph()?;
        let mut uses: BTreeMap<usize, GeometryUse> = BTreeMap::new();
        let mut materials = BTreeSet::new();
        let mut primitive_count = 0;
        for mesh in &self.meshes {
            primitive_count += mesh.primitives.len();
            if mesh.primitives.is_empty() || primitive_count > 2048 {
                return Err(unsupported());
            }
            for primitive in &mesh.primitives {
                let position = primitive
                    .attributes
                    .get(&Attribute::Position)
                    .ok_or_else(unsupported)?;
                let vertex_count = self.accessors.get(*position).ok_or_else(unsupported)?.count;
                if primitive.mode.unwrap_or(4) != 4
                    || primitive.indices.is_none() && !vertex_count.is_multiple_of(3)
                {
                    return Err(unsupported());
                }
                for (attribute, &index) in &primitive.attributes {
                    if self.accessors.get(index).ok_or_else(unsupported)?.count != vertex_count {
                        return Err(unsupported());
                    }
                    Self::assign(&mut uses, index, Some(*attribute), vertex_count)?;
                }
                if let Some(index) = primitive.indices {
                    let count = self.accessors.get(index).ok_or_else(unsupported)?.count;
                    if !count.is_multiple_of(3) {
                        return Err(unsupported());
                    }
                    Self::assign(&mut uses, index, None, vertex_count)?;
                }
                if let Some(index) = primitive.material {
                    let material = self.materials.get(index).ok_or_else(unsupported)?;
                    for (_, coord) in material.textures() {
                        let attribute = match coord {
                            0 => Attribute::TexCoord0,
                            1 => Attribute::TexCoord1,
                            _ => return Err(unsupported()),
                        };
                        if !primitive.attributes.contains_key(&attribute) {
                            return Err(unsupported());
                        }
                    }
                    materials.insert(index);
                }
            }
        }
        if uses.len() != self.accessors.len() || materials.len() != self.materials.len() {
            return Err(unsupported());
        }
        Ok(uses.into_values().collect())
    }

    fn assign(
        uses: &mut BTreeMap<usize, GeometryUse>,
        index: usize,
        attribute: Option<Attribute>,
        vertex_limit: usize,
    ) -> Result<()> {
        let usage = uses.entry(index).or_insert(GeometryUse {
            attribute,
            vertex_limit,
        });
        if usage.attribute != attribute {
            return Err(unsupported());
        }
        usage.vertex_limit = usage.vertex_limit.min(vertex_limit);
        Ok(())
    }

    fn hierarchy(&self) -> Result<()> {
        let mut parents = vec![false; self.nodes.len()];
        let mut meshes = BTreeSet::new();
        for node in &self.nodes {
            if node.matrix.is_some()
                && (node.rotation.is_some() || node.translation.is_some() || node.scale.is_some())
                || !node
                    .matrix
                    .iter()
                    .flatten()
                    .chain(node.rotation.iter().flatten())
                    .chain(node.translation.iter().flatten())
                    .chain(node.scale.iter().flatten())
                    .all(|value| value.is_finite())
                || node.matrix.is_some_and(|matrix| {
                    [matrix[3], matrix[7], matrix[11], matrix[15]] != [0.0, 0.0, 0.0, 1.0]
                })
                || node.rotation.is_some_and(|quaternion| {
                    (quaternion.iter().map(|value| value * value).sum::<f32>() - 1.0).abs() > 0.002
                })
            {
                return Err(unsupported());
            }
            if let Some(mesh) = node.mesh {
                if mesh >= self.meshes.len() {
                    return Err(unsupported());
                }
                meshes.insert(mesh);
            }
            for &child in &node.children {
                if std::mem::replace(parents.get_mut(child).ok_or_else(unsupported)?, true) {
                    return Err(unsupported());
                }
            }
        }
        let mut reached = BTreeSet::new();
        for scene in &self.scenes {
            let roots = scene.nodes.iter().copied().collect::<BTreeSet<_>>();
            if roots.len() != scene.nodes.len()
                || roots.iter().any(|&root| parents.get(root) != Some(&false))
            {
                return Err(unsupported());
            }
            let mut pending = roots.into_iter().collect::<Vec<_>>();
            while let Some(node) = pending.pop() {
                if reached.insert(node) {
                    pending.extend(self.nodes[node].children.iter().copied());
                }
            }
        }
        if meshes.len() != self.meshes.len() || reached.len() != self.nodes.len() {
            return Err(unsupported());
        }
        Ok(())
    }

    fn texture_graph(&self) -> Result<()> {
        let mut images = BTreeSet::new();
        let mut samplers = BTreeSet::new();
        for texture in &self.textures {
            if texture.source >= self.images.len() {
                return Err(unsupported());
            }
            images.insert(texture.source);
            if let Some(index) = texture.sampler {
                if index >= self.samplers.len() {
                    return Err(unsupported());
                }
                samplers.insert(index);
            }
        }
        if images.len() != self.images.len()
            || samplers.len() != self.samplers.len()
            || self.samplers.iter().any(|sampler| {
                !matches!(sampler.mag_filter, None | Some(9728 | 9729))
                    || !matches!(sampler.min_filter, None | Some(9728 | 9729 | 9984..=9987))
                    || [sampler.wrap_s, sampler.wrap_t]
                        .into_iter()
                        .any(|wrap| !matches!(wrap, None | Some(33071 | 33648 | 10497)))
            })
        {
            return Err(unsupported());
        }
        let mut textures = BTreeSet::new();
        for material in &self.materials {
            if !material.valid() {
                return Err(unsupported());
            }
            for (index, _) in material.textures() {
                if index >= self.textures.len() {
                    return Err(unsupported());
                }
                textures.insert(index);
            }
        }
        if textures.len() != self.textures.len() {
            return Err(unsupported());
        }
        Ok(())
    }
}

impl Material {
    fn textures(&self) -> impl Iterator<Item = (usize, usize)> {
        let pbr = self.pbr_metallic_roughness.as_ref();
        [
            pbr.and_then(|value| value.base_color_texture.as_ref()),
            pbr.and_then(|value| value.metallic_roughness_texture.as_ref()),
            self.emissive_texture.as_ref(),
        ]
        .into_iter()
        .flatten()
        .map(|info| (info.index, info.tex_coord.unwrap_or(0)))
        .chain(
            self.normal_texture
                .iter()
                .map(|info| (info.index, info.tex_coord.unwrap_or(0))),
        )
        .chain(
            self.occlusion_texture
                .iter()
                .map(|info| (info.index, info.tex_coord.unwrap_or(0))),
        )
    }

    fn valid(&self) -> bool {
        let unit = |value: &f32| (0.0..=1.0).contains(value);
        self.emissive_factor.iter().flatten().all(unit)
            && self
                .alpha_cutoff
                .is_none_or(|value| value.is_finite() && value >= 0.0)
            && self
                .normal_texture
                .as_ref()
                .and_then(|item| item.scale)
                .is_none_or(f32::is_finite)
            && self
                .occlusion_texture
                .as_ref()
                .and_then(|item| item.strength)
                .iter()
                .all(unit)
            && self.pbr_metallic_roughness.as_ref().is_none_or(|pbr| {
                pbr.base_color_factor
                    .iter()
                    .flatten()
                    .chain(pbr.metallic_factor.iter())
                    .chain(pbr.roughness_factor.iter())
                    .all(unit)
            })
    }
}
