use std::collections::{BTreeMap, BTreeSet};

use crate::{Error, Result};

use super::{MAX_LINE, value};
use crate::project::privacy::scene::schema::{Material, Sampler, Texture};

const MAX_LIBRARIES: usize = 8;
const MAX_MATERIALS: usize = 256;
const MAX_IMAGES: usize = 32;
const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;

pub(super) fn unsupported() -> Error {
    Error::Link(
        "CLEAN_OBJ_MATERIAL_UNSUPPORTED",
        "An OBJ material or texture is missing, ambiguous or outside the verified archive profile",
    )
}

pub(super) type AssetLookup<'scope> = dyn Fn(&str) -> Option<(u32, &'scope [u8])> + 'scope;

pub(super) struct Scope<'a> {
    pub(super) model: &'a str,
    pub(super) lookup: &'a AssetLookup<'a>,
}

struct Map {
    path: String,
    clamp: bool,
}

struct Definition {
    library: u32,
    properties: BTreeSet<&'static str>,
    diffuse: Option<[f32; 3]>,
    map: Option<Map>,
}

impl Definition {
    fn new(library: u32) -> Self {
        Self {
            library,
            properties: BTreeSet::new(),
            diffuse: None,
            map: None,
        }
    }

    fn attribute(&mut self, key: &str, rest: &str, source: &str) -> Result<()> {
        let kind = match key {
            "Kd" => {
                self.diffuse = Some(rgb(rest)?);
                "Kd"
            }
            "Ka" | "Ks" | "Ke" => {
                if rgb(rest)? != [0.0; 3] {
                    return Err(unsupported());
                }
                match key {
                    "Ka" => "Ka",
                    "Ks" => "Ks",
                    _ => "Ke",
                }
            }
            "d" | "Tr" => {
                if scalar(rest)? != if key == "d" { 1.0 } else { 0.0 } {
                    return Err(unsupported());
                }
                if key == "d" { "d" } else { "Tr" }
            }
            "illum" if matches!(rest, "1" | "2") => "illum",
            // The accepted illumination models have neither refraction nor a nonzero specular term.
            "Ns" if (0.0..=1000.0).contains(&scalar(rest)?) => "Ns",
            "Ni" if (0.001..=10.0).contains(&scalar(rest)?) => "Ni",
            "map_Kd" => {
                let mut paths = fields(rest)?.into_iter();
                let mut path = paths.next().ok_or_else(unsupported)?;
                let clamp = if path == "-clamp" {
                    let clamp = match paths.next() {
                        Some("on") => true,
                        Some("off") => false,
                        _ => return Err(unsupported()),
                    };
                    path = paths.next().ok_or_else(unsupported)?;
                    clamp
                } else {
                    false
                };
                if path.starts_with('-') || paths.next().is_some() {
                    return Err(unsupported());
                }
                self.map = Some(Map {
                    path: relative(source, path)?,
                    clamp,
                });
                "map_Kd"
            }
            _ => return Err(unsupported()),
        };
        if !self.properties.insert(kind) {
            return Err(unsupported());
        }
        Ok(())
    }
}

pub(super) struct Image<'a> {
    pub(super) mime: &'static str,
    pub(super) bytes: &'a [u8],
}

#[derive(Default)]
pub(super) struct Palette<'a> {
    scope: Option<Scope<'a>>,
    libraries: BTreeSet<u32>,
    definitions: BTreeMap<String, Definition>,
    assigned: BTreeMap<Option<String>, (usize, bool)>,
    image_ids: BTreeMap<u32, usize>,
    texture_ids: BTreeMap<(usize, bool), usize>,
    pub(super) materials: Vec<Material>,
    pub(super) images: Vec<Image<'a>>,
    pub(super) textures: Vec<Texture>,
    pub(super) samplers: Vec<Sampler>,
    pub(super) consumed: BTreeSet<u32>,
}

impl<'a> Palette<'a> {
    pub(super) fn scoped(model: &'a str, lookup: &'a AssetLookup<'a>) -> Self {
        Self {
            scope: Some(Scope { model, lookup }),
            ..Self::default()
        }
    }

    pub(super) fn add_libraries(&mut self, rest: &str) -> Result<()> {
        let scope = self.scope.as_ref().ok_or_else(unsupported)?;
        let paths = fields(rest)?;
        if paths.is_empty() {
            return Err(unsupported());
        }
        for reference in paths {
            let path = relative(scope.model, reference)?;
            if !extension(&path, "mtl") {
                return Err(unsupported());
            }
            let (id, bytes) = (scope.lookup)(&path).ok_or_else(unsupported)?;
            if self.libraries.insert(id) {
                if self.libraries.len() > MAX_LIBRARIES {
                    return Err(Error::Limit);
                }
                library(&mut self.definitions, &path, id, bytes)?;
            }
        }
        Ok(())
    }

    pub(super) fn select(&self, rest: &str) -> Result<String> {
        let name = identifier(rest)?;
        self.definitions
            .contains_key(&name)
            .then_some(name)
            .ok_or_else(unsupported)
    }

    pub(super) fn bind(&mut self, name: Option<&String>, has_uv: bool) -> Result<usize> {
        let key = name.cloned();
        if let Some(&(index, textured)) = self.assigned.get(&key) {
            if textured && !has_uv {
                return Err(unsupported());
            }
            return Ok(index);
        }
        let index = self.materials.len();
        let (diffuse, texture) = if let Some(name) = name {
            let material = self.definitions.get(name).ok_or_else(unsupported)?;
            let diffuse = material.diffuse;
            self.consumed.insert(material.library);
            let texture = if let Some(map) = &material.map {
                if !has_uv {
                    return Err(unsupported());
                }
                let clamp = map.clamp;
                let (id, image) = self.image(map)?;
                self.consumed.insert(id);
                Some(self.texture(id, image, clamp)?)
            } else {
                None
            };
            (diffuse, texture)
        } else {
            (None, None)
        };
        self.materials.push(Material::matte(diffuse, texture));
        self.assigned.insert(key, (index, texture.is_some()));
        Ok(index)
    }

    fn image(&self, map: &Map) -> Result<(u32, Image<'a>)> {
        let mime = if extension(&map.path, "png") {
            "image/png"
        } else if extension(&map.path, "jpg") || extension(&map.path, "jpeg") {
            "image/jpeg"
        } else {
            return Err(unsupported());
        };
        let scope = self.scope.as_ref().ok_or_else(unsupported)?;
        let (id, bytes) = (scope.lookup)(&map.path).ok_or_else(unsupported)?;
        if bytes.len() > MAX_IMAGE_BYTES {
            return Err(Error::Limit);
        }
        Ok((id, Image { mime, bytes }))
    }

    fn texture(&mut self, id: u32, image: Image<'a>, clamp: bool) -> Result<usize> {
        if !self.image_ids.contains_key(&id) && self.images.len() >= MAX_IMAGES {
            return Err(Error::Limit);
        }
        let index = *self.image_ids.entry(id).or_insert_with(|| {
            let index = self.images.len();
            self.images.push(image);
            index
        });
        let texture = *self.texture_ids.entry((index, clamp)).or_insert_with(|| {
            if clamp && self.samplers.is_empty() {
                self.samplers.push(Sampler::clamped());
            }
            let texture = self.textures.len();
            self.textures
                .push(Texture::with_image(index, clamp.then_some(0)));
            texture
        });
        Ok(texture)
    }
}

fn library(
    definitions: &mut BTreeMap<String, Definition>,
    path: &str,
    id: u32,
    bytes: &[u8],
) -> Result<()> {
    let text = std::str::from_utf8(bytes).map_err(|_| unsupported())?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut current = None;
    for line in text.lines() {
        if line.len() > MAX_LINE {
            return Err(Error::Limit);
        }
        let line = line
            .split_once('#')
            .map_or(line, |(body, _)| body)
            .trim_ascii();
        if line.is_empty() {
            continue;
        }
        if line.ends_with('\\')
            || line
                .chars()
                .any(|character| character.is_control() && character != '\t')
        {
            return Err(unsupported());
        }
        let (key, rest) = line
            .split_once(|ch: char| ch.is_ascii_whitespace())
            .ok_or_else(unsupported)?;
        let rest = rest.trim_ascii();
        if key == "newmtl" {
            if definitions.len() == MAX_MATERIALS {
                return Err(Error::Limit);
            }
            let name = identifier(rest)?;
            if definitions
                .insert(name.clone(), Definition::new(id))
                .is_some()
            {
                return Err(unsupported());
            }
            current = Some(name);
        } else {
            let material = current
                .as_ref()
                .and_then(|name| definitions.get_mut(name))
                .ok_or_else(unsupported)?;
            material.attribute(key, rest, path)?;
        }
    }
    current.map(|_| ()).ok_or_else(unsupported)
}

fn identifier(text: &str) -> Result<String> {
    let name = text.split_ascii_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.len() > 256 || name.contains(['"', '\\']) {
        return Err(unsupported());
    }
    Ok(name)
}

fn scalar(text: &str) -> Result<f32> {
    value(text).map_err(|_| unsupported())
}

fn rgb(text: &str) -> Result<[f32; 3]> {
    let mut fields = text.split_ascii_whitespace();
    let color = [
        scalar(fields.next().ok_or_else(unsupported)?)?,
        scalar(fields.next().ok_or_else(unsupported)?)?,
        scalar(fields.next().ok_or_else(unsupported)?)?,
    ];
    if fields.next().is_some()
        || color
            .iter()
            .any(|component| !(0.0..=1.0).contains(component))
    {
        return Err(unsupported());
    }
    Ok(color)
}

fn fields(mut text: &str) -> Result<Vec<&str>> {
    let mut parts = Vec::new();
    loop {
        text = text.trim_ascii_start();
        if text.is_empty() {
            return Ok(parts);
        }
        if let Some(quoted) = text.strip_prefix('"') {
            let (part, tail) = quoted.split_once('"').ok_or_else(unsupported)?;
            if tail
                .chars()
                .next()
                .is_some_and(|next| !next.is_ascii_whitespace())
            {
                return Err(unsupported());
            }
            parts.push(part);
            text = tail;
        } else {
            let end = text
                .find(|ch: char| ch.is_ascii_whitespace())
                .unwrap_or(text.len());
            let (part, tail) = text.split_at(end);
            if part.contains('"') {
                return Err(unsupported());
            }
            parts.push(part);
            text = tail;
        }
    }
}

fn relative(base: &str, reference: &str) -> Result<String> {
    if reference.is_empty()
        || reference.len() > 1024
        || reference.starts_with('/')
        || reference.contains(['\\', ':', '%', '#', '?'])
        || reference.chars().any(char::is_control)
    {
        return Err(unsupported());
    }
    let mut path = base
        .rsplit_once('/')
        .map_or_else(Vec::new, |(dir, _)| dir.split('/').collect());
    for part in reference.split('/') {
        match part {
            "" => return Err(unsupported()),
            "." => {}
            ".." => {
                path.pop().ok_or_else(unsupported)?;
            }
            part => path.push(part),
        }
    }
    if path.is_empty() || matches!(reference.rsplit('/').next(), Some("." | "..")) {
        return Err(unsupported());
    }
    Ok(path.join("/"))
}

fn extension(path: &str, suffix: &str) -> bool {
    path.rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case(suffix))
}
