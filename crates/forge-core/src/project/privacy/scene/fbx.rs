mod binary;
mod geometry;

use std::collections::{BTreeMap, BTreeSet};

use super::{
    MAX_SOURCE,
    obj::{Geometry, polygon},
    schema::{Material, Node as GltfNode, Scene},
};
use crate::{Error, Result};
use binary::{Node, Value};

const DEFAULT_ROTATION: [f32; 4] = [0.0, 0.0, 0.0, 1.0];

fn unsupported() -> Error {
    Error::Link(
        "CLEAN_FBX_UNSUPPORTED",
        "The FBX is outside the verified static polygon and transform profile",
    )
}

pub(super) fn read(
    source: &[u8],
    check: &mut impl FnMut() -> Result<()>,
) -> Result<(Scene, Vec<u8>)> {
    if source.len() as u64 > MAX_SOURCE {
        return Err(Error::Limit);
    }
    let root = binary::parse(source, check)?;
    root.names(&[
        b"FBXHeaderExtension",
        b"FileId",
        b"CreationTime",
        b"Creator",
        b"GlobalSettings",
        b"Documents",
        b"References",
        b"Definitions",
        b"Objects",
        b"Connections",
        b"Takes",
    ])?;
    if let Some(header) = root.one(b"FBXHeaderExtension")?
        && let Some(encryption) = header.one(b"EncryptionType")?
        && encryption.integer()? != 0
    {
        return Err(unsupported());
    }
    if let Some(references) = root.one(b"References")? {
        references.names(&[])?;
        if !references.values.is_empty() {
            return Err(unsupported());
        }
    }
    check_document(root.one(b"Documents")?)?;
    if let Some(takes) = root.one(b"Takes")? {
        takes.names(&[b"Current"])?;
        if let Some(current) = takes.one(b"Current")?
            && !current.string()?.is_empty()
        {
            return Err(unsupported());
        }
    }
    let basis = basis(root.required(b"GlobalSettings")?)?;
    let defaults = defaults(root.one(b"Definitions")?)?;
    let objects = root.required(b"Objects")?;
    objects.names(&[b"Model", b"Geometry"])?;
    if objects.children.len() > 256 {
        return Err(Error::Limit);
    }
    let mut models = Vec::new();
    let mut mesh_sources = Vec::new();
    let mut ids = BTreeMap::new();
    for object in &objects.children {
        let [id, Value::Text(_), Value::Text(kind)] = object.values.as_slice() else {
            return Err(unsupported());
        };
        let id = id.int()?;
        let index = match (object.name, *kind) {
            (b"Model", b"Mesh" | b"Null") => {
                let index = models.len();
                models.push(Model::read(object, *kind == b"Mesh", defaults)?);
                Object::Model(index)
            }
            (b"Geometry", b"Mesh") => {
                let index = mesh_sources.len();
                mesh_sources.push(object);
                Object::Mesh(index)
            }
            _ => return Err(unsupported()),
        };
        if id == 0 || ids.insert(id, index).is_some() {
            return Err(unsupported());
        }
    }
    if mesh_sources.is_empty() {
        return Err(unsupported());
    }
    let owners = connect(
        root.required(b"Connections")?,
        &ids,
        &mut models,
        mesh_sources.len(),
    )?;
    let mut buffer = Geometry::default();
    let mut budget = 64 * 1024 * 1024;
    let mut polygons = polygon::Budget::default();
    let mut primitives = Vec::new();
    let mut materials = Vec::new();
    let mut sides = BTreeMap::new();
    for (index, source) in mesh_sources.into_iter().enumerate() {
        check()?;
        let side = models[owners[index]].double_sided;
        let material = *sides.entry(side).or_insert_with(|| {
            let index = materials.len();
            materials.push(Material::geometry(side));
            index
        });
        primitives.push(geometry::read(
            source,
            &mut buffer,
            material,
            &mut budget,
            &mut polygons,
            check,
        )?);
    }
    let mut roots = models
        .iter()
        .enumerate()
        .filter_map(|(index, model)| model.parent.is_none().then_some(index))
        .collect::<Vec<_>>();
    if roots.is_empty() {
        return Err(unsupported());
    }
    let mut nodes = models.into_iter().map(Model::gltf).collect::<Vec<_>>();
    if let Some(basis) = basis {
        let index = nodes.len();
        nodes.push(GltfNode::basis(roots, basis));
        roots = vec![index];
    }
    let mut scene = Scene::from_static_meshes(
        primitives,
        buffer.accessors,
        buffer.views,
        buffer.bytes.len(),
        materials,
    );
    scene.set_graph(nodes, roots);
    Ok((scene, buffer.bytes))
}

fn check_document(documents: Option<&Node<'_>>) -> Result<()> {
    if let Some(documents) = documents {
        documents.names(&[b"Count", b"Document"])?;
        if documents.required(b"Count")?.integer()? != 1 {
            return Err(unsupported());
        }
        let document = documents.required(b"Document")?;
        document.names(&[b"Properties70", b"RootNode"])?;
        if !matches!(
            document.values.as_slice(),
            [Value::Int(_), Value::Text(_), Value::Text(b"Scene")]
        ) || document.required(b"RootNode")?.integer()? != 0
        {
            return Err(unsupported());
        }
        for (name, (_, value)) in properties(document)? {
            if !matches!(name, b"SourceObject" | b"ActiveAnimStackName")
                || !matches!(value, [] | [Value::Text(b"")])
            {
                return Err(unsupported());
            }
        }
    }
    Ok(())
}

type Properties<'a> = BTreeMap<&'a [u8], (&'a [u8], &'a [Value<'a>])>;

fn properties<'a>(node: &'a Node<'a>) -> Result<Properties<'a>> {
    let mut properties = BTreeMap::new();
    if let Some(values) = node.one(b"Properties70")? {
        for value in &values.children {
            if value.name != b"P" || !value.children.is_empty() {
                return Err(unsupported());
            }
            let [
                Value::Text(name),
                Value::Text(_),
                Value::Text(_),
                Value::Text(flags),
                rest @ ..,
            ] = value.values.as_slice()
            else {
                return Err(unsupported());
            };
            if properties.insert(*name, (*flags, rest)).is_some() {
                return Err(unsupported());
            }
        }
    }
    Ok(properties)
}

fn scalar(values: &[Value<'_>]) -> Result<f64> {
    let [value] = values else {
        return Err(unsupported());
    };
    value.number()
}

fn vector(values: &[Value<'_>]) -> Result<[f32; 3]> {
    let [x, y, z] = values else {
        return Err(unsupported());
    };
    let result = [x.number()? as f32, y.number()? as f32, z.number()? as f32];
    result
        .iter()
        .all(|n| n.is_finite())
        .then_some(result)
        .ok_or_else(unsupported)
}

fn basis(global: &Node<'_>) -> Result<Option<[f32; 16]>> {
    global.names(&[b"Properties70", b"Version"])?;
    let settings = properties(global)?;
    let axis = |key: &[u8]| -> Result<usize> {
        let (.., values) = settings.get(key).ok_or_else(unsupported)?;
        let n = scalar(values)?;
        if !matches!(n, 0.0 | 1.0 | 2.0) {
            return Err(unsupported());
        }
        Ok(n as usize)
    };
    let sign = |key: &[u8]| -> Result<f32> {
        let (.., values) = settings.get(key).ok_or_else(unsupported)?;
        let n = scalar(values)?;
        if !matches!(n, -1.0 | 1.0) {
            return Err(unsupported());
        }
        Ok(n as f32)
    };
    let axes = [axis(b"CoordAxis")?, axis(b"UpAxis")?, axis(b"FrontAxis")?];
    let signs = [
        sign(b"CoordAxisSign")?,
        sign(b"UpAxisSign")?,
        sign(b"FrontAxisSign")?,
    ];
    if axes[0] == axes[1] || axes[1] == axes[2] || axes[0] == axes[2] {
        return Err(unsupported());
    }
    let even = matches!(axes, [0, 1, 2] | [1, 2, 0] | [2, 0, 1]);
    if signs.iter().product::<f32>() != if even { 1.0 } else { -1.0 } {
        return Err(unsupported());
    }
    let meters = scalar(
        settings
            .get(b"UnitScaleFactor".as_slice())
            .ok_or_else(unsupported)?
            .1,
    )? / 100.0;
    if !(1e-6..=1e6).contains(&meters) {
        return Err(unsupported());
    }
    for (name, (_, values)) in settings {
        match name {
            b"CoordAxis"
            | b"UpAxis"
            | b"FrontAxis"
            | b"CoordAxisSign"
            | b"UpAxisSign"
            | b"FrontAxisSign"
            | b"UnitScaleFactor"
            | b"OriginalUpAxis"
            | b"OriginalUpAxisSign"
            | b"OriginalUnitScaleFactor"
            | b"DefaultCamera"
            | b"TimeMode"
            | b"TimeSpanStart"
            | b"TimeSpanStop"
            | b"CustomFrameRate"
            | b"TimeProtocol"
            | b"SnapOnFrameMode" => {}
            b"AmbientColor" if vector(values)? == [0.0; 3] => {}
            _ => return Err(unsupported()),
        }
    }
    if axes == [0, 1, 2] && signs == [1.0; 3] && meters == 1.0 {
        return Ok(None);
    }
    let mut matrix = [0.0; 16];
    matrix[15] = 1.0;
    for (target, source) in axes.into_iter().enumerate() {
        matrix[4 * source + target] = signs[target] * meters as f32;
    }
    Ok(Some(matrix))
}

#[derive(Clone, Copy)]
struct Transform {
    translation: [f32; 3],
    rotation: [f32; 3],
    scale: [f32; 3],
    inherit: u8,
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            translation: [0.0; 3],
            rotation: [0.0; 3],
            scale: [1.0; 3],
            inherit: 0,
        }
    }
}

impl Transform {
    fn properties(&mut self, node: &Node<'_>) -> Result<()> {
        for (name, (flags, values)) in properties(node)? {
            match name {
                b"Lcl Translation" => self.translation = vector(values)?,
                b"Lcl Rotation" => {
                    self.rotation = vector(values)?;
                    if self.rotation.iter().any(|angle| angle.abs() > 36_000.0) {
                        return Err(unsupported());
                    }
                }
                b"Lcl Scaling" => {
                    self.scale = vector(values)?;
                    if self.scale.iter().any(|n| !(1e-6..=1e6).contains(n)) {
                        return Err(unsupported());
                    }
                }
                b"InheritType" => {
                    let n = scalar(values)?;
                    if !matches!(n, 0.0 | 1.0) {
                        return Err(unsupported());
                    }
                    self.inherit = n as u8;
                }
                b"RotationOffset"
                | b"RotationPivot"
                | b"ScalingOffset"
                | b"ScalingPivot"
                | b"PreRotation"
                | b"PostRotation"
                | b"GeometricTranslation"
                | b"GeometricRotation"
                    if vector(values)? == [0.0; 3] => {}
                b"GeometricScaling" if vector(values)? == [1.0; 3] => {}
                b"Visibility" | b"Visibility Inheritance" | b"Show" if scalar(values)? == 1.0 => {}
                b"RotationOrder"
                | b"QuaternionInterpolate"
                | b"TranslationActive"
                | b"ScalingActive"
                | b"RotationSpaceForLimitOnly"
                    if scalar(values)? == 0.0 => {}
                b"TranslationMinX" | b"TranslationMinY" | b"TranslationMinZ"
                | b"TranslationMaxX" | b"TranslationMaxY" | b"TranslationMaxZ"
                | b"RotationMinX" | b"RotationMinY" | b"RotationMinZ" | b"RotationMaxX"
                | b"RotationMaxY" | b"RotationMaxZ" | b"ScalingMinX" | b"ScalingMinY"
                | b"ScalingMinZ" | b"ScalingMaxX" | b"ScalingMaxY" | b"ScalingMaxZ"
                    if scalar(values)? == 0.0 => {}
                b"TranslationMin"
                | b"TranslationMax"
                | b"RotationMin"
                | b"RotationMax"
                | b"ScalingMin"
                | b"ScalingMax"
                | b"RotationStiffnessX"
                | b"RotationStiffnessY"
                | b"RotationStiffnessZ"
                | b"RotationActive"
                | b"AxisLen"
                | b"MinDampRangeX"
                | b"MinDampRangeY"
                | b"MinDampRangeZ"
                | b"MaxDampRangeX"
                | b"MaxDampRangeY"
                | b"MaxDampRangeZ"
                | b"MinDampStrengthX"
                | b"MinDampStrengthY"
                | b"MinDampStrengthZ"
                | b"MaxDampStrengthX"
                | b"MaxDampStrengthY"
                | b"MaxDampStrengthZ"
                | b"PreferedAngleX"
                | b"PreferedAngleY"
                | b"PreferedAngleZ"
                | b"NegativePercentShapeSupport"
                | b"DefaultAttributeIndex"
                | b"Freeze"
                | b"LODBox" => {}
                b"LookAtProperty" | b"UpVectorProperty" if values.is_empty() => {}
                // Unknown user properties are inert in a scene with exclusively OO connections.
                _ if flags.contains(&b'U') && !protected_transform(name) => {}
                _ => return Err(unsupported()),
            }
        }
        Ok(())
    }

    fn quaternion(self) -> [f32; 4] {
        if self.rotation == [0.0; 3] {
            return DEFAULT_ROTATION;
        }
        let [(sx, cx), (sy, cy), (sz, cz)] = self
            .rotation
            .map(|v| (f64::from(v).to_radians() * 0.5).sin_cos());
        [
            sx * cy * cz - cx * sy * sz,
            cx * sy * cz + sx * cy * sz,
            cx * cy * sz - sx * sy * cz,
            cx * cy * cz + sx * sy * sz,
        ]
        .map(|value| value as f32)
    }
}

fn protected_transform(name: &[u8]) -> bool {
    [
        b"Rotation".as_slice(),
        b"Translation",
        b"Scaling",
        b"PreRotation",
        b"PostRotation",
        b"Geometric",
        b"Visibility",
        b"Lcl ",
        b"Show",
        b"LookAtProperty",
        b"UpVectorProperty",
        b"Quaternion",
        b"InheritType",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
}

fn defaults(node: Option<&Node<'_>>) -> Result<Transform> {
    let mut transform = Transform::default();
    if let Some(node) = node {
        node.names(&[b"Version", b"Count", b"ObjectType"])?;
        let mut seen = BTreeSet::new();
        for object in node
            .children
            .iter()
            .filter(|child| child.name == b"ObjectType")
        {
            let [Value::Text(name)] = object.values.as_slice() else {
                return Err(unsupported());
            };
            if !seen.insert(*name) {
                return Err(unsupported());
            }
            object.names(&[b"Count", b"PropertyTemplate"])?;
            let template = object.one(b"PropertyTemplate")?;
            match (*name, template) {
                (b"Model", Some(template))
                    if matches!(template.values.as_slice(), [Value::Text(b"FbxNode")]) =>
                {
                    template.names(&[b"Properties70"])?;
                    transform.properties(template)?;
                }
                (b"Geometry", Some(template))
                    if matches!(template.values.as_slice(), [Value::Text(b"FbxMesh")]) =>
                {
                    template.names(&[b"Properties70"])?;
                    geometry_properties(template)?;
                }
                (b"Model" | b"Geometry" | b"GlobalSettings", None) => {}
                _ => return Err(unsupported()),
            }
        }
    }
    Ok(transform)
}

fn geometry_properties(node: &Node<'_>) -> Result<()> {
    for (name, (flags, values)) in properties(node)? {
        match name {
            b"Primary Visibility" if scalar(values)? == 1.0 => {}
            b"Color" | b"BBoxMin" | b"BBoxMax" | b"Casts Shadows" | b"Receive Shadows" => {}
            _ if flags.contains(&b'U') && name != b"Primary Visibility" => {}
            _ => return Err(unsupported()),
        }
    }
    Ok(())
}

struct Model {
    transform: Transform,
    mesh_expected: bool,
    double_sided: bool,
    parent: Option<usize>,
    linked: bool,
    children: Vec<usize>,
    mesh: Option<usize>,
}

impl Model {
    fn read(node: &Node<'_>, mesh_expected: bool, mut transform: Transform) -> Result<Self> {
        node.names(&[
            b"Properties70",
            b"Version",
            b"MultiLayer",
            b"MultiTake",
            b"Shading",
            b"Culling",
        ])?;
        for flag in [b"MultiLayer".as_slice(), b"MultiTake"] {
            if let Some(value) = node.one(flag)?
                && value.integer()? != 0
            {
                return Err(unsupported());
            }
        }
        transform.properties(node)?;
        let double_sided = match node.one(b"Culling")?.map(Node::string).transpose()? {
            None | Some(b"CullingOff") => true,
            Some(b"CullingOnCW") => false,
            _ => return Err(unsupported()),
        };
        Ok(Self {
            transform,
            mesh_expected,
            double_sided,
            parent: None,
            linked: false,
            children: Vec::new(),
            mesh: None,
        })
    }

    fn gltf(self) -> GltfNode {
        GltfNode::transformed(
            self.mesh,
            self.children,
            self.transform.translation,
            self.transform.quaternion(),
            self.transform.scale,
        )
    }
}

#[derive(Clone, Copy)]
enum Object {
    Mesh(usize),
    Model(usize),
}

fn connect(
    graph: &Node<'_>,
    objects: &BTreeMap<i64, Object>,
    models: &mut [Model],
    meshes: usize,
) -> Result<Vec<usize>> {
    let mut owners = vec![None; meshes];
    for connection in &graph.children {
        if connection.name != b"C" || !connection.children.is_empty() {
            return Err(unsupported());
        }
        let [Value::Text(b"OO"), child, parent] = connection.values.as_slice() else {
            return Err(unsupported());
        };
        let child = objects.get(&child.int()?).ok_or_else(unsupported)?;
        let parent = match parent.int()? {
            0 => None,
            value => match objects.get(&value) {
                Some(Object::Model(model)) => Some(*model),
                _ => return Err(unsupported()),
            },
        };
        match *child {
            Object::Model(index) => {
                if models[index].linked || parent == Some(index) {
                    return Err(unsupported());
                }
                models[index].linked = true;
                models[index].parent = parent;
                if let Some(parent) = parent {
                    models[parent].children.push(index);
                }
            }
            Object::Mesh(mesh) => {
                let parent = parent.ok_or_else(unsupported)?;
                if !models[parent].mesh_expected
                    || models[parent].mesh.is_some()
                    || owners[mesh].is_some()
                {
                    return Err(unsupported());
                }
                models[parent].mesh = Some(mesh);
                owners[mesh] = Some(parent);
            }
        }
    }
    for (index, model) in models.iter().enumerate() {
        if !model.linked || model.mesh_expected != model.mesh.is_some() {
            return Err(unsupported());
        }
        let mut parent = model.parent;
        let mut ancestors = BTreeSet::new();
        while let Some(id) = parent {
            if id == index || !ancestors.insert(id) {
                return Err(unsupported());
            }
            let [x, y, z] = models[id].transform.scale;
            if model.transform.inherit == 0 && (x != y || y != z) {
                return Err(unsupported());
            }
            parent = models[id].parent;
        }
    }
    owners
        .into_iter()
        .collect::<Option<Vec<_>>>()
        .ok_or_else(unsupported)
}
