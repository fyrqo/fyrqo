//! The unary schema subset. A field number is never derived from the order of a Rust map.
#![forbid(unsafe_code)]

use super::Fault::{self, InvalidArgument as Invalid, ResourceExhausted as Limit};
use serde::Deserialize;
use serde_json::{Map, Value as Json};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scalar {
    Bool,
    Sint32,
    String,
    Double,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Kind {
    Atom(Scalar),
    Nested(Vec<Field>),
}

impl Kind {
    fn wire(&self) -> u32 {
        match self {
            Self::Atom(Scalar::Bool | Scalar::Sint32) => 0,
            Self::Atom(Scalar::Double) => 1,
            Self::Atom(Scalar::String) | Self::Nested(_) => 2,
        }
    }
}

#[derive(Deserialize)]
struct Field {
    name: String,
    tag: u32,
    kind: Kind,
    repeated: bool,
}

#[derive(Deserialize)]
pub(super) struct Message {
    schema: Json,
    fields: Vec<Field>,
}

impl Message {
    pub(super) fn validate(&self, value: Json) -> Result<Json, Fault> {
        let (value, issues) = crate::schema::validate(&self.schema, &crate::Value::from(value), "", false);
        if !issues.is_empty() {
            return Err(Invalid);
        }
        value.json_tree().map_err(|_| Invalid)
    }
    pub(super) fn decode(&self, bytes: &[u8], mut budget: usize) -> Result<Json, Fault> {
        decode(&self.fields, bytes, &mut budget, Map::new())
    }
    pub(super) fn fill_lists(&self, value: &mut Json, mut budget: usize) -> Result<(), Fault> {
        fn fill(fields: &[Field], value: &mut Json, budget: &mut usize) -> Result<(), Fault> {
            let Some(obj) = value.as_object_mut() else { return Ok(()) };
            for f in fields {
                if f.repeated {
                    count(budget)?;
                    obj.entry(&f.name).or_insert_with(|| Json::Array(Vec::new()));
                }
                let Kind::Nested(nested) = &f.kind else { continue };
                let Some(item) = obj.get_mut(&f.name) else { continue };
                if f.repeated {
                    if let Json::Array(items) = item {
                        for child in items {
                            count(budget)?;
                            fill(nested, child, budget)?;
                        }
                    }
                } else {
                    count(budget)?;
                    fill(nested, item, budget)?;
                }
            }
            Ok(())
        }
        fill(&self.fields, value, &mut budget)
    }
    pub(super) fn encode(&self, value: &Json, max: usize, mut budget: usize) -> Result<Vec<u8>, Fault> {
        let mut out = Vec::new();
        encode(&self.fields, value, &mut out, max, &mut budget)?;
        Ok(out)
    }
}

fn count(budget: &mut usize) -> Result<(), Fault> {
    *budget = budget.checked_sub(1).ok_or(Limit)?;
    Ok(())
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Fault> {
        let (data, rest) = self.0.split_at_checked(n).ok_or(Invalid)?;
        self.0 = rest;
        Ok(data)
    }
    fn uint(&mut self) -> Result<u32, Fault> {
        let mut n = 0;
        for shift in (0..35).step_by(7) {
            let b = self.take(1)?[0];
            if shift == 28 && b >= 16 {
                return Err(Invalid);
            }
            n |= u32::from(b & 127) << shift;
            if b < 128 {
                return Ok(n);
            }
        }
        Err(Invalid)
    }
    fn block(&mut self) -> Result<&'a [u8], Fault> {
        let n = self.uint()?;
        self.take(usize::try_from(n).map_err(|_| Invalid)?)
    }
    fn skip(&mut self, key: u32, budget: &mut usize, depth: u64) -> Result<(), Fault> {
        match key & 7 {
            0 => {
                for i in 0..10 {
                    let b = self.take(1)?[0];
                    if i == 9 && b > 1 {
                        return Err(Invalid);
                    }
                    if b < 128 {
                        break;
                    }
                }
            }
            1 => {
                self.take(8)?;
            }
            2 => {
                self.block()?;
            }
            3 => {
                if depth >= crate::defaults::SCHEMA_MAX_DEPTH {
                    return Err(Invalid);
                }
                loop {
                    let member = self.uint()?;
                    if member < 8 {
                        return Err(Invalid);
                    }
                    if member & 7 == 4 {
                        if member >> 3 != key >> 3 {
                            return Err(Invalid);
                        }
                        break;
                    }
                    count(budget)?;
                    self.skip(member, budget, depth + 1)?;
                }
            }
            5 => {
                self.take(4)?;
            }
            _ => return Err(Invalid),
        }
        Ok(())
    }
    fn value(&mut self, kind: &Kind, budget: &mut usize) -> Result<Json, Fault> {
        count(budget)?;
        Ok(match kind {
            Kind::Nested(fields) => decode(fields, self.block()?, budget, Map::new())?,
            Kind::Atom(Scalar::Bool) => Json::from(self.uint()? != 0),
            Kind::Atom(Scalar::Sint32) => {
                let n = self.uint()?;
                Json::from((n >> 1).cast_signed() ^ -(n & 1).cast_signed())
            }
            Kind::Atom(Scalar::Double) => {
                let n = f64::from_le_bytes(self.take(8)?.try_into().map_err(|_| Invalid)?);
                if !n.is_finite() {
                    return Err(Invalid);
                }
                Json::from(n)
            }
            Kind::Atom(Scalar::String) => Json::from(std::str::from_utf8(self.block()?).map_err(|_| Invalid)?),
        })
    }
}

fn decode(fields: &[Field], bytes: &[u8], budget: &mut usize, mut result: Map<String, Json>) -> Result<Json, Fault> {
    let mut r = Reader(bytes);
    for f in fields.iter().filter(|f| f.repeated) {
        if result.contains_key(&f.name) {
            continue;
        }
        count(budget)?;
        result.insert(f.name.clone(), Json::Array(Vec::new()));
    }
    while !r.0.is_empty() {
        let key = r.uint()?;
        let tag = key >> 3;
        if tag == 0 {
            return Err(Invalid);
        }
        let wire = key & 7;
        let index = usize::try_from(tag - 1).map_err(|_| Invalid)?;
        let Some(f) = fields.get(index).filter(|f| f.tag == tag).or_else(|| fields.iter().find(|f| f.tag == tag))
        else {
            count(budget)?;
            r.skip(key, budget, 0)?;
            continue;
        };
        let packed = f.repeated && wire == 2 && f.kind.wire() != 2;
        if !packed && wire != f.kind.wire() {
            return Err(Invalid);
        }
        if f.repeated {
            let list = result.get_mut(&f.name).and_then(Json::as_array_mut).ok_or(Invalid)?;
            if packed {
                let mut block = Reader(r.block()?);
                if block.0.is_empty() {
                    count(budget)?
                }
                while !block.0.is_empty() {
                    list.push(block.value(&f.kind, budget)?);
                }
            } else {
                list.push(r.value(&f.kind, budget)?);
            }
        } else if let Kind::Nested(nested) = &f.kind {
            count(budget)?;
            let previous = match result.remove(&f.name) {
                Some(Json::Object(m)) => m,
                _ => Map::new(),
            };
            result.insert(f.name.clone(), decode(nested, r.block()?, budget, previous)?);
        } else {
            result.insert(f.name.clone(), r.value(&f.kind, budget)?);
        }
    }
    Ok(Json::Object(result))
}

fn put(out: &mut Vec<u8>, mut n: u32) {
    while n >= 128 {
        out.push(n.to_le_bytes()[0] | 128);
        n >>= 7;
    }
    out.push(n.to_le_bytes()[0]);
}

fn encode(fields: &[Field], value: &Json, out: &mut Vec<u8>, max: usize, budget: &mut usize) -> Result<(), Fault> {
    let object = value.as_object().ok_or(Invalid)?;
    let mut present = 0;
    for f in fields {
        if f.repeated {
            count(budget)?;
        }
        let Some(value) = object.get(&f.name) else { continue };
        present += 1;
        let items = if f.repeated { value.as_array().ok_or(Invalid)?.as_slice() } else { std::slice::from_ref(value) };
        for item in items {
            count(budget)?;
            put(out, (f.tag << 3) | f.kind.wire());
            match &f.kind {
                Kind::Atom(Scalar::Bool) => put(out, u32::from(item.as_bool().ok_or(Invalid)?)),
                Kind::Atom(Scalar::Sint32) => {
                    let n = i32::try_from(item.as_i64().ok_or(Invalid)?).map_err(|_| Invalid)?;
                    put(out, ((n << 1) ^ (n >> 31)).cast_unsigned());
                }
                Kind::Atom(Scalar::Double) => out.extend_from_slice(&item.as_f64().ok_or(Invalid)?.to_le_bytes()),
                Kind::Atom(Scalar::String) => {
                    let bytes = item.as_str().ok_or(Invalid)?.as_bytes();
                    put(out, u32::try_from(bytes.len()).map_err(|_| Limit)?);
                    if out.len().saturating_add(bytes.len()) > max {
                        return Err(Limit);
                    }
                    out.extend_from_slice(bytes);
                }
                Kind::Nested(list) => {
                    let mut inner = Vec::new();
                    encode(list, item, &mut inner, max.saturating_sub(out.len()), budget)?;
                    put(out, u32::try_from(inner.len()).map_err(|_| Limit)?);
                    out.extend_from_slice(&inner);
                }
            }
            if out.len() > max {
                return Err(Limit);
            }
        }
    }
    if object.len() != present {
        return Err(Invalid);
    }
    Ok(())
}
