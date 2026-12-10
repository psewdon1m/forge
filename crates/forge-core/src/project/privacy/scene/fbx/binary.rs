use std::io::Read;

use flate2::bufread::ZlibDecoder;

use super::{Error, Result, unsupported};
use crate::assets::FBX_BINARY;

const FOOT_MAGIC: [u8; 16] = [
    0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b,
];

#[derive(Clone, Copy)]
pub(super) enum Value<'a> {
    Int(i64),
    Float(f64),
    Text(&'a [u8]),
    Array(Array<'a>),
    Data,
}

impl Value<'_> {
    pub(super) fn int(self) -> Result<i64> {
        match self {
            Self::Int(value) => Ok(value),
            _ => Err(unsupported()),
        }
    }

    pub(super) fn number(self) -> Result<f64> {
        let value = match self {
            Self::Int(value) => value as f64,
            Self::Float(value) => value,
            _ => return Err(unsupported()),
        };
        value.is_finite().then_some(value).ok_or_else(unsupported)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Array<'a> {
    pub(super) kind: u8,
    count: usize,
    compressed: bool,
    bytes: &'a [u8],
}

impl<'a> Array<'a> {
    fn decode(self, remaining: &mut usize) -> Result<std::borrow::Cow<'a, [u8]>> {
        let width = match self.kind {
            b'i' | b'f' => 4,
            b'l' | b'd' => 8,
            b'b' | b'c' => 1,
            _ => return Err(unsupported()),
        };
        let length = self.count.checked_mul(width).ok_or(Error::Limit)?;
        *remaining = remaining.checked_sub(length).ok_or(Error::Limit)?;
        if !self.compressed {
            return (self.bytes.len() == length)
                .then_some(self.bytes.into())
                .ok_or_else(unsupported);
        }
        let mut decoder = ZlibDecoder::new(self.bytes);
        let mut output = Vec::new();
        (&mut decoder)
            .take((length + 1) as u64)
            .read_to_end(&mut output)
            .map_err(|_| unsupported())?;
        if output.len() != length || decoder.total_in() != self.bytes.len() as u64 {
            return Err(unsupported());
        }
        Ok(output.into())
    }

    pub(super) fn integer(self, remaining: &mut usize) -> Result<Vec<i64>> {
        let entries = self.decode(remaining)?;
        Ok(match self.kind {
            b'i' => entries
                .chunks_exact(4)
                .map(|bytes| i32::from_le_bytes(bytes.try_into().unwrap()) as i64)
                .collect(),
            b'l' => entries
                .chunks_exact(8)
                .map(|bytes| i64::from_le_bytes(bytes.try_into().unwrap()))
                .collect(),
            _ => return Err(unsupported()),
        })
    }

    pub(super) fn floats(self, remaining: &mut usize) -> Result<Vec<f32>> {
        let entries = self.decode(remaining)?;
        let values: Vec<f32> = match self.kind {
            b'f' => entries
                .chunks_exact(4)
                .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()))
                .collect(),
            b'd' => entries
                .chunks_exact(8)
                .map(|bytes| f64::from_le_bytes(bytes.try_into().unwrap()) as f32)
                .collect(),
            _ => return Err(unsupported()),
        };
        if !values.iter().all(|value| value.is_finite()) {
            return Err(unsupported());
        }
        Ok(values)
    }
}

pub(super) struct Node<'a> {
    pub(super) name: &'a [u8],
    pub(super) values: Vec<Value<'a>>,
    pub(super) children: Vec<Node<'a>>,
}

impl<'a> Node<'a> {
    pub(super) fn one(&self, name: &[u8]) -> Result<Option<&Self>> {
        let mut matches = self.children.iter().filter(|child| child.name == name);
        let first = matches.next();
        if matches.next().is_some() {
            return Err(unsupported());
        }
        Ok(first)
    }

    pub(super) fn required(&self, name: &[u8]) -> Result<&Self> {
        self.one(name)?.ok_or_else(unsupported)
    }

    pub(super) fn names(&self, allowed: &[&[u8]]) -> Result<()> {
        if self
            .children
            .iter()
            .any(|child| !allowed.contains(&child.name))
        {
            return Err(unsupported());
        }
        Ok(())
    }

    pub(super) fn string(&self) -> Result<&'a [u8]> {
        match self.values.as_slice() {
            [Value::Text(text)] if self.children.is_empty() => Ok(text),
            _ => Err(unsupported()),
        }
    }

    pub(super) fn integer(&self) -> Result<i64> {
        match self.values.as_slice() {
            [value] if self.children.is_empty() => value.int(),
            _ => Err(unsupported()),
        }
    }

    pub(super) fn array(&self) -> Result<Array<'a>> {
        match self.values.as_slice() {
            [Value::Array(array)] if self.children.is_empty() => Ok(*array),
            _ => Err(unsupported()),
        }
    }
}

pub(super) fn parse<'a>(
    source: &'a [u8],
    check: &mut impl FnMut() -> Result<()>,
) -> Result<Node<'a>> {
    let mut header = source.strip_prefix(FBX_BINARY).ok_or_else(unsupported)?;
    let version = u32::from_le_bytes(take(&mut header, 4)?.try_into().unwrap());
    if !(7400..=7700).contains(&version) || version % 100 != 0 {
        return Err(unsupported());
    }
    let mut reader = Reader {
        source,
        width: if version >= 7500 { 8 } else { 4 },
        nodes: 0,
    };
    let mut at = FBX_BINARY.len() + 4;
    let mut children = Vec::new();
    while let Some(node) = reader.node(&mut at, source.len(), 0, check)? {
        children.push(node);
    }
    let footer = &source[at..];
    let data = footer.strip_suffix(&FOOT_MAGIC).ok_or_else(unsupported)?;
    let tail = data
        .get(data.len().saturating_sub(124)..)
        .ok_or_else(unsupported)?;
    if !(140..=160).contains(&data.len())
        || tail.get(..4) != Some(&version.to_le_bytes())
        || tail[4..].iter().any(|&byte| byte != 0)
    {
        return Err(unsupported());
    }
    Ok(Node {
        name: b"",
        values: Vec::new(),
        children,
    })
}

struct Reader<'a> {
    source: &'a [u8],
    width: usize,
    nodes: usize,
}

impl<'a> Reader<'a> {
    fn node(
        &mut self,
        at: &mut usize,
        parent_end: usize,
        depth: usize,
        check: &mut impl FnMut() -> Result<()>,
    ) -> Result<Option<Node<'a>>> {
        self.nodes += 1;
        if self.nodes > 32_768 || depth > 24 {
            return Err(Error::Limit);
        }
        if self.nodes.is_multiple_of(128) {
            check()?;
        }
        let start = *at;
        let mut body = self.source.get(start..parent_end).ok_or_else(unsupported)?;
        let end = self.word(&mut body)?;
        let count = self.word(&mut body)?;
        let property_bytes = self.word(&mut body)?;
        let name_len = usize::from(take(&mut body, 1)?[0]);
        if end == 0 {
            if count != 0 || property_bytes != 0 || name_len != 0 {
                return Err(unsupported());
            }
            *at += self.width * 3 + 1;
            return Ok(None);
        }
        if end <= start || end > parent_end || count > 64 || name_len == 0 {
            return Err(unsupported());
        }
        let name = take(&mut body, name_len)?;
        let mut props = take(&mut body, property_bytes)?;
        let mut values = Vec::with_capacity(count);
        for _ in 0..count {
            values.push(property(&mut props)?);
        }
        if !props.is_empty() {
            return Err(unsupported());
        }
        *at = parent_end - body.len();
        if *at > end {
            return Err(unsupported());
        }
        let mut children = Vec::new();
        if *at < end {
            let subtree_end = end
                .checked_sub(self.width * 3 + 1)
                .ok_or_else(unsupported)?;
            if *at > subtree_end || self.source[subtree_end..end].iter().any(|&byte| byte != 0) {
                return Err(unsupported());
            }
            while *at < subtree_end {
                children.push(
                    self.node(at, subtree_end, depth + 1, check)?
                        .ok_or_else(unsupported)?,
                );
            }
        }
        *at = end;
        Ok(Some(Node {
            name,
            values,
            children,
        }))
    }

    fn word(&self, bytes: &mut &[u8]) -> Result<usize> {
        let value = match self.width {
            4 => u64::from(u32::from_le_bytes(take(bytes, 4)?.try_into().unwrap())),
            _ => u64::from_le_bytes(take(bytes, 8)?.try_into().unwrap()),
        };
        usize::try_from(value).map_err(|_| Error::Limit)
    }
}

fn take<'a>(input: &mut &'a [u8], count: usize) -> Result<&'a [u8]> {
    let (prefix, rest) = input.split_at_checked(count).ok_or_else(unsupported)?;
    *input = rest;
    Ok(prefix)
}

fn word(input: &mut &[u8]) -> Result<usize> {
    Ok(u32::from_le_bytes(take(input, 4)?.try_into().unwrap()) as usize)
}

fn property<'a>(input: &mut &'a [u8]) -> Result<Value<'a>> {
    let kind = take(input, 1)?[0];
    Ok(match kind {
        b'C' | b'B' => Value::Int(i64::from(take(input, 1)?[0])),
        b'Y' => Value::Int(i16::from_le_bytes(take(input, 2)?.try_into().unwrap()).into()),
        b'I' => Value::Int(i32::from_le_bytes(take(input, 4)?.try_into().unwrap()).into()),
        b'L' => Value::Int(i64::from_le_bytes(take(input, 8)?.try_into().unwrap())),
        b'F' => Value::Float(f32::from_le_bytes(take(input, 4)?.try_into().unwrap()).into()),
        b'D' => Value::Float(f64::from_le_bytes(take(input, 8)?.try_into().unwrap())),
        b'S' | b'R' => {
            let length = word(input)?;
            let bytes = take(input, length)?;
            if kind == b'S' {
                Value::Text(bytes)
            } else {
                Value::Data
            }
        }
        b'f' | b'd' | b'i' | b'l' | b'b' | b'c' => {
            let count = word(input)?;
            let compressed = match word(input)? {
                0 => false,
                1 => true,
                _ => return Err(unsupported()),
            };
            let length = word(input)?;
            Value::Array(Array {
                kind,
                count,
                compressed,
                bytes: take(input, length)?,
            })
        }
        _ => return Err(unsupported()),
    })
}
