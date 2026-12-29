//! The values that cross between a Rust server and the JavaScript beside it, as bytes. `serve/beside-values.ts` has the
//! same form and describes it: both sides write the same bytes for the same value, so the JavaScript can tell whether
//! an argument was changed. The serialized form of state ([`crate::serial`]) is not used here: it keeps two references
//! to one object as one, and its TypeScript side takes dates and getters and loses a key named `__proto__`.

use crate::defaults::BESIDE_FRAME_BYTES;
use crate::js::{Fault, Object, own_properties};
use crate::serial::Path;
use crate::{Result, Value};
use std::sync::Arc;

const UNDEFINED: u8 = 0;
const NULL: u8 = 1;
const FALSE: u8 = 2;
const TRUE: u8 = 3;
const NUMBER: u8 = 4;
const TEXT: u8 = 5;
const LIST: u8 = 6;
const OBJECT: u8 = 7;
/// Only with a request: a file of a validated form, from Rust.
const FILE: u8 = 8;
/// Only from a route: data that is still to come, by its number.
const PROMISE: u8 = 9;

/// Why a value can't cross.
pub(super) enum Refused {
    /// What it has that is no plain data, and where.
    Kind(&'static str, String),
    Deep,
    Large,
}

/// A call of `id` with `args`: the id, how many arguments, and each.
///
/// # Errors
/// For an argument that is not plain data, or nested deeper than the stack goes, and for more than fits a frame.
pub(super) fn request(id: &str, args: &[Value]) -> Result<Vec<u8>> {
    let mut out = Writer::default();
    let write = |out: &mut Writer, i: usize, arg: &Value| {
        out.value(arg, &Path::Root).map_err(|why| {
            let (kind, text) = match why {
                Refused::Kind(what, path) => {
                    let at = if path.is_empty() { path } else { format!(", at {path}") };
                    let text =
                        format!("{what} as argument {}{at}: only plain data goes from Rust to JavaScript", i + 1);
                    ("TypeError", text)
                }
                Refused::Deep => ("RangeError", format!("a value that is nested too deep as argument {}", i + 1)),
                Refused::Large => ("RangeError", too_large()),
            };
            crate::Error::from(Fault::new(kind, format!("{} was given {text}", super::name(id))))
        })
    };
    // The build made both: the name of a function, and as many arguments as a call has in the source.
    out.length(id.len());
    out.0.extend_from_slice(id.as_bytes());
    out.length(args.len());
    for (i, arg) in args.iter().enumerate() {
        write(&mut out, i, arg)?;
    }
    Ok(out.0)
}

pub(super) fn too_large() -> String {
    format!("more than {} MiB", BESIDE_FRAME_BYTES >> 20)
}

/// The bytes, and whether files may be among them.
#[derive(Default)]
pub(super) struct Writer(pub(super) Vec<u8>, pub(super) bool);

impl Writer {
    /// A length that [`Writer::within`] has seen, so it fits.
    #[allow(clippy::cast_possible_truncation)]
    pub(super) fn length(&mut self, length: usize) {
        self.0.extend_from_slice(&(length as u32).to_le_bytes());
    }

    /// Fails when `more` bytes don't fit a frame any more.
    fn within(&self, more: usize) -> Result<(), Refused> {
        if self.0.len().saturating_add(more) > limit() { Err(Refused::Large) } else { Ok(()) }
    }

    pub(super) fn text(&mut self, text: &str) -> Result<(), Refused> {
        self.within(4 + text.len())?;
        self.length(text.len());
        self.0.extend_from_slice(text.as_bytes());
        Ok(())
    }

    /// A value at the top. One that is refused leaves nothing behind.
    pub(super) fn whole(&mut self, v: &Value) -> Result<(), Refused> {
        let start = self.0.len();
        self.value(v, &Path::Root).inspect_err(|_| self.0.truncate(start))
    }

    fn file(&mut self, file: &crate::js::File) -> Result<(), Refused> {
        self.0.push(FILE);
        self.text(&file.name)?;
        self.text(&file.content_type)?;
        self.within(12 + file.bytes.len())?;
        self.0.extend_from_slice(&file.last_modified.to_le_bytes());
        self.length(file.bytes.len());
        self.0.extend_from_slice(&file.bytes);
        Ok(())
    }

    fn value(&mut self, v: &Value, path: &Path<'_>) -> Result<(), Refused> {
        let refused = |what| Err(Refused::Kind(what, path.to_string()));
        self.within(9)?;
        match v {
            Value::Undefined => self.0.push(UNDEFINED),
            Value::Null => self.0.push(NULL),
            Value::Bool(b) => self.0.push(if *b { TRUE } else { FALSE }),
            Value::Number(n) => {
                self.0.push(NUMBER);
                // One NaN for all of them.
                let n = if n.is_nan() { f64::NAN } else { *n };
                self.0.extend_from_slice(&n.to_le_bytes());
            }
            Value::String(s) => {
                self.0.push(TEXT);
                self.text(s)?;
            }
            Value::Array(items) => {
                crate::stack::check().map_err(|_| Refused::Deep)?;
                self.within(5 + items.len())?;
                self.0.push(LIST);
                self.length(items.len());
                for (i, item) in items.iter().enumerate() {
                    self.value(item, &Path::Item(path, i))?;
                }
            }
            Value::Object(o) => {
                crate::stack::check().map_err(|_| Refused::Deep)?;
                self.within(5 + o.len())?;
                self.0.push(OBJECT);
                self.length(o.len());
                for (key, item) in own_properties(o) {
                    self.text(key)?;
                    self.value(item, &Path::Field(path, key))?;
                }
            }
            Value::Html(_) | Value::Children(_) => return refused("a rendered element"),
            Value::Function => return refused("a function"),
            Value::Promise(_) => return refused("a Promise"),
            Value::File(file) if self.1 => self.file(file)?,
            Value::File(_) => return refused("a File"),
            Value::Response(_) => return refused("a Response"),
            Value::Error(e) if e.is_response() => return refused("a Response"),
            Value::Error(_) => return refused("an Error"),
            Value::Url(_) => return refused("a URL"),
        }
        Ok(())
    }
}

fn limit() -> usize {
    usize::try_from(BESIDE_FRAME_BYTES).unwrap_or(usize::MAX)
}

/// Why an answer can't be read: it is nested deeper than the stack goes, or no value at all.
pub(super) enum Unread {
    Deep,
    Broken,
}

/// Reads what the JavaScript has written.
pub(super) struct Reader<'a> {
    left: &'a [u8],
    /// Makes the value of data that is still to come, where a route may give some.
    later: Option<Later<'a>>,
}

/// Gives the value for the promise with this number.
type Later<'a> = &'a mut dyn FnMut(u32) -> Value;

impl<'a> Reader<'a> {
    pub(super) fn new(bytes: &'a [u8]) -> Reader<'a> {
        Reader { left: bytes, later: None }
    }

    pub(super) fn with_later(bytes: &'a [u8], later: Later<'a>) -> Reader<'a> {
        Reader { left: bytes, later: Some(later) }
    }

    /// All that is left.
    pub(super) fn rest(self) -> &'a [u8] {
        self.left
    }

    /// The one value that all of the bytes are.
    pub(super) fn whole(mut self) -> Result<Value, Unread> {
        let value = self.value()?;
        if self.left.is_empty() { Ok(value) } else { Err(Unread::Broken) }
    }

    fn take(&mut self, size: usize) -> Result<&'a [u8], Unread> {
        let (taken, rest) = self.left.split_at_checked(size).ok_or(Unread::Broken)?;
        self.left = rest;
        Ok(taken)
    }

    pub(super) fn bytes<const N: usize>(&mut self) -> Result<[u8; N], Unread> {
        self.take(N)?.try_into().map_err(|_| Unread::Broken)
    }

    pub(super) fn length(&mut self) -> Result<usize, Unread> {
        usize::try_from(u32::from_le_bytes(self.bytes()?)).map_err(|_| Unread::Broken)
    }

    pub(super) fn text(&mut self) -> Result<&'a str, Unread> {
        let size = self.length()?;
        std::str::from_utf8(self.take(size)?).map_err(|_| Unread::Broken)
    }

    /// How many values are in the list or object that begins. Each takes a byte at least: a length that is wrong makes
    /// no room for more.
    fn inside(&mut self) -> Result<usize, Unread> {
        crate::stack::check().map_err(|_| Unread::Deep)?;
        let count = self.length()?;
        if count <= self.left.len() { Ok(count) } else { Err(Unread::Broken) }
    }

    fn value(&mut self) -> Result<Value, Unread> {
        let [what] = self.bytes()?;
        Ok(match what {
            UNDEFINED => Value::Undefined,
            NULL => Value::Null,
            FALSE => Value::Bool(false),
            TRUE => Value::Bool(true),
            NUMBER => Value::Number(f64::from_le_bytes(self.bytes()?)),
            TEXT => Value::str(self.text()?),
            LIST => {
                let count = self.inside()?;
                let mut items = Vec::with_capacity(count);
                for _ in 0..count {
                    items.push(self.value()?);
                }
                Value::array(items)
            }
            OBJECT => {
                let count = self.inside()?;
                let mut object = Object::new();
                object.reserve(count);
                for _ in 0..count {
                    let key = self.text()?;
                    object.insert(key.to_owned(), self.value()?);
                }
                Value::Object(Arc::new(object))
            }
            PROMISE => {
                let number = u32::from_le_bytes(self.bytes()?);
                self.later.as_mut().ok_or(Unread::Broken)?(number)
            }
            _ => return Err(Unread::Broken),
        })
    }
}
