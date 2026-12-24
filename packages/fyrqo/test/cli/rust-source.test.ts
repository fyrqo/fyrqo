import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crateDirs } from '../../src/cli/app-crates.ts'
import { type CrateInfo, foundList, scanCrate } from '../../src/cli/crates.ts'
import { RUST_MARKS, readRust } from '../../src/cli/rust-source.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const MANIFEST = '[package]\nname = "app-server"\nversion = "0.0.0"\n'

/** What the build finds in a crate with this `src/lib.rs`, and the files beside it. */
function scan(lib: string, files: Record<string, string> = {}): CrateInfo {
  const found = scanCrate(create({ 'Cargo.toml': MANIFEST, 'src/lib.rs': lib, ...files }))
  if (!found) throw new Error('no crate')
  return found
}

const names = (lib: string): string[] => scan(lib).exports.map((e) => e.name)

/** Why the build stops at a source, without the folder of the test. */
function stops(lib: string): string {
  try {
    scan(lib)
  } catch (e) {
    if (e instanceof Error) return e.message.replace(/^.*?(?=src\/lib\.rs)/, '')
  }
  return 'nothing'
}

const KEPT = '#[fyrqo::export]\npub fn kept() -> u32 { 1 }\n'
const SERVED = '#[fyrqo::api(GET, "/served")]\npub fn served() -> u32 { 1 }\n'
/** Code that never closes what it opens, if a text or a comment is read as code. */
const OPEN = '#[fyrqo::export] pub fn shown() { ('

/** Texts, characters and comments, each a whole item, with what a reader without Rust's rules stumbles over. */
const LITERALS: Record<string, string> = {
  'a quote as a character': `const Q: char = '"';`,
  'a quote as a byte': `const Q: u8 = b'"';`,
  'an escaped apostrophe': `const Q: char = '\\'';`,
  'an escaped backslash': `const Q: char = '\\\\';`,
  'a character by its number': `const Q: [char; 2] = ['\\u{22}', '\\x22'];`,
  'a character of two units': `const Q: char = '😀';`,
  'lifetimes beside characters': `fn first<'a, 'b>(a: &'a str, _b: &'b str) -> (&'a str, char) { (a, '"') }`,
  'a label': `fn turn() { 'outer: loop { break 'outer; } }`,
  'a text with a quote': `const Q: &str = "\\"${OPEN}";`,
  'a text that ends in a backslash': `const Q: &str = "C:\\\\";`,
  'a text with comment signs': `const Q: &str = "http://example.com/* ${OPEN}";`,
  'a text over two lines': `const Q: &str = "one \\\n   ${OPEN}\n two";`,
  'a raw text that ends in a backslash': `const Q: &str = r"C:\\";`,
  'a raw text with quotes': `const Q: &str = r#"a "quoted" ${OPEN} \\"#;`,
  'a raw text with a hash': `const Q: &str = r##"a "# ${OPEN}"##;`,
  'a text of bytes': `const Q: &[u8] = b"\\"${OPEN}";`,
  'a raw text of bytes': `const Q: &[u8] = br#"" ${OPEN}"#;`,
  'a C text': `const Q: &std::ffi::CStr = c"\\"${OPEN}";`,
  'a raw C text': `const Q: &std::ffi::CStr = cr#"" ${OPEN}"#;`,
  'a comment in a comment': `/* one /* two */ " ${OPEN} */`,
  'a comment with an apostrophe': `// it's "open ${OPEN}`,
  'a comment for the docs': `/// Don't call "it: ${OPEN}\nfn quiet() {}`,
  'a comment for the module': `//! Not "code: ${OPEN}`,
  'a block comment for the docs': `/** ${OPEN} " */\nfn quiet() {}`,
  'a raw name': `fn r#type() -> &'static str { r"type" }`,
  'an attribute with brackets and quotes': `#[doc = "see [\\"it\\"] ${OPEN}"]\nfn quiet() {}`,
}

for (const [what, item] of Object.entries(LITERALS))
  test(`${what} hides nothing below it, and shows nothing`, () => {
    expect(names(`${item}\n${KEPT}${SERVED}`)).toEqual(['kept', 'served'])
  })

test('all of them in one file, before, between and in the exports', () => {
  const items = Object.values(LITERALS).filter((item) => !item.startsWith('//!'))
  const lib = items.map((item, i) => `mod m${i} {\n${item}\n${KEPT.replace('kept', `kept_${i}`)}}`)
  expect(names(lib.join('\n'))).toEqual(items.map((_, i) => `kept_${i}`))
  const body = `#[fyrqo::export]\npub fn first() -> char { let _ = ("}", r"\\", '"'); '}' }\n`
  expect(names(body + KEPT)).toEqual(['first', 'kept'])
})

test('every way to write an attribute is found', () => {
  const written: Record<string, string> = {
    'by its path': '#[fyrqo::export]',
    'from the root': '#[::fyrqo::export]',
    'with spaces and a comment': '#[ fyrqo :: export /* here */ ]',
    'before others':
      '#[fyrqo::export]\n#[doc = "see [x] and \\"]"]\n/// Text.\n#[allow(dead_code)]',
    'after others': '#[allow(dead_code)]\n#[cfg_attr(test, allow(unused))]\n#[fyrqo::export]',
    'for some targets': '#[cfg_attr(not(target_arch = "wasm32"), fyrqo::export)]',
    'for every build but a test': '#[cfg_attr(not(test), fyrqo::export)]',
    'for all of several':
      '#[cfg_attr(any(not(test), feature = "x"), allow(dead_code), fyrqo::export)]',
  }
  for (const [how, attribute] of Object.entries(written))
    expect([how, names(`${attribute}\npub fn kept() -> u32 { 1 }`)]).toEqual([how, ['kept']])
  const uses: Record<string, string> = {
    'use fyrqo::export;': '#[export]',
    'use fyrqo::{Ctx, export as shared};': '#[shared]',
    'use ::fyrqo::*;': '#[export]',
  }
  for (const [use, attribute] of Object.entries(uses))
    expect([use, names(`${use}\n${attribute}\npub fn kept() -> u32 { 1 }`)]).toEqual([
      use,
      ['kept'],
    ])
  const api = scan('use fyrqo::api as route;\n#[route(GET, r#"/a"#)]\npub fn a() -> u32 { 1 }')
  expect(api.exports.map((e) => e.api)).toEqual([{ method: 'GET', path: '/a' }])
})

test('every kind of function is found, with its parameters and result', () => {
  const lib = `
#[fyrqo::export]
fn private(a: u8) -> u8 { a }
#[fyrqo::export]
pub(crate) const fn constant() -> [u8; 2] { [1, 2] }
#[fyrqo::export]
pub async unsafe fn later<'a, T: Fn(&str) -> bool>(ctx: &fyrqo::Ctx, #[allow(unused)] mut a: Vec<(u8, T)>) -> Result<(), String>
where
    T: Clone,
{ Ok(()) }
#[fyrqo::export]
pub extern "C" fn r#type() {}
#[fyrqo::export]
pub fn größe() -> f64 { 1.0 }
`
  const read = scan(lib).exports.map((e) => [e.name, e.async, e.params, e.ret])
  expect(read).toEqual([
    ['private', false, [{ name: 'a', rust: 'u8' }], 'u8'],
    ['constant', false, [], '[u8; 2]'],
    ['later', true, [{ name: 'a', rust: 'Vec<(u8, T)>' }], 'Result<(), String>'],
    ['type', false, [], '()'],
    ['größe', false, [], 'f64'],
  ])
})

test('modules in a file are part of the path, and what only a test has is left out', () => {
  const lib = `
pub mod text { pub mod deep { ${KEPT} } }
#[fyrqo::export]
pub fn outside() {}
#[cfg(test)]
mod tests { #[fyrqo::export] pub fn in_a_test() {} }
#[cfg(test)]
mod helpers;
#[cfg(all(test, unix))]
#[fyrqo::export]
pub fn for_a_test() {}
#[cfg(any(test, unix))]
#[fyrqo::export]
pub fn on_unix() {}
`
  const files = { 'src/helpers.rs': KEPT, 'src/helpers/more.rs': KEPT, 'src/helpers_too.rs': KEPT }
  expect(scan(lib, files).exports.map((e) => e.wrapper)).toEqual([
    'app_server::helpers_too::__fyrqo_export_kept',
    'app_server::text::deep::__fyrqo_export_kept',
    'app_server::__fyrqo_export_outside',
    'app_server::__fyrqo_export_on_unix',
  ])
})

test('a feature counts when the crate has it by default', () => {
  const features = '\n[features]\ndefault = ["api"]\napi = ["items"]\nitems = []\nadmin = []\n'
  const lib = `
#[cfg(feature = "api")]
#[fyrqo::export]
pub fn with_api() {}
#[cfg_attr(feature = "items", fyrqo::export)]
pub fn with_items() {}
#[cfg_attr(feature = "admin", fyrqo::export)]
pub fn only_admin() {}
#[cfg(all(feature = "api", not(feature = "admin")))]
#[fyrqo::export]
pub fn no_admin() {}
#[cfg(feature = "admin")]
mod admin;
`
  const files = { 'Cargo.toml': MANIFEST + features, 'src/admin.rs': KEPT }
  const found = scan(lib, files).exports.map((e) => e.name)
  expect(found).toEqual(['with_api', 'with_items', 'no_admin'])
})

test('the build stops at an attribute it cannot read, with the file and the line', () => {
  expect(stops('\n#[fyrqo::api(GET, "/a")]\nfn a() -> u32 { 1 }')).toBe(
    'src/lib.rs:2: #[fyrqo::api] needs a public, non-generic function',
  )
  expect(stops('#[fyrqo::api(GET, "/a")]\npub fn a<T>() -> u32 { 1 }')).toContain('non-generic')
  expect(stops('#[fyrqo::api(get, "/a")]\npub fn a() -> u32 { 1 }')).toContain('an HTTP method')
  expect(stops('#[fyrqo::export]\npub struct A;')).toContain('needs a function')
  const one = '#[fyrqo::api(GET, "/a")]'
  expect(stops(`${one}\n#[fyrqo::api(GET, "/b")]\npub fn a() {}`)).toBe(
    'src/lib.rs:2: This function has #[fyrqo::api] already, on line 1, and takes one such attribute. Write another function for this one, which can call the first',
  )
  expect(stops(`#[fyrqo::export]\n/// Docs.\n${one}\npub fn a() {}`)).toContain(
    'has #[fyrqo::export] already',
  )
  expect(stops('#[fyrqo::before]\npub fn a() {}')).toContain('needs a `pub async fn`')
  expect(stops('#[fyrqo::scheduled]\nasync fn a() {}')).toContain('needs a `pub async fn`')
  expect(stops('#[fyrqo::queue("mail")]\npub fn a() {}')).toContain('needs a `pub async fn`')
  expect(stops('#[fyrqo::plugin]\nfn a() -> A { A }')).toContain('needs a `pub fn`')
  expect(stops('#[fyrqo::codec("a/b")]\nstruct A;')).toContain('needs a `pub struct`')
  expect(stops('#[fyrqo::codec]\npub struct A;')).toContain('needs the media type')
  const macro = `macro_rules! ends {
  ($name:ident) => { #[fyrqo::export] pub fn $name() {} };
}
ends!(a);`
  expect(stops(macro)).toStartWith('src/lib.rs:2: #[fyrqo::export] is in the macro `ends`')
})

test('the macros get a list of everything that was found, crate by crate', () => {
  const app = scan(`${KEPT}${SERVED}
#[fyrqo::before]
pub async fn auth(ctx: Arc<Ctx>) -> Result<Before> { todo!() }
#[fyrqo::after]
pub async fn stamp(ctx: Arc<Ctx>, response: Response) -> Result<Response> { todo!() }
#[fyrqo::plugin]
pub fn tenant() -> Tenant { Tenant }
#[fyrqo::scheduled]
pub async fn nightly() {}
#[fyrqo::queue("mail")]
pub async fn r#type() {}
#[fyrqo::codec("text/csv")]
pub struct Csv;
`)
  const none = scan('pub fn plain() {}')
  const marks = [
    'export kept',
    'api served',
    'before auth',
    'after stamp',
    'plugin tenant',
    'scheduled nightly',
    'queue type',
    'codec Csv',
  ]
  expect(foundList([none.dir, app.dir], [none, app]).split('\n')).toEqual([
    `crate ${none.dir}`,
    `crate ${app.dir}`,
    ...marks,
  ])
  expect(marks.map((m) => m.split(' ')[0]).sort()).toEqual(Object.keys(RUST_MARKS).sort())
})

test('the names are those of the attributes that the crate has', () => {
  const macros = join(import.meta.dir, '../../../../crates/fyrqo-macros/src/lib.rs')
  const source = readFileSync(macros, 'utf8')
  const attributes = source.matchAll(/#\[proc_macro_attribute\]\s*pub fn (\w+)/g)
  expect(Array.from(attributes, ([, name]) => name).sort()).toEqual(Object.keys(RUST_MARKS).sort())
})

test('the code keeps the place of everything', () => {
  const source = `const A: &str = "é😀"; /* 😀 */ const B: char = '😀';\n${KEPT}`
  const { code, marked } = readRust(source)
  expect(code).toHaveLength(source.length)
  expect(marked.map((m) => source.slice(m.item))).toEqual(['pub fn kept() -> u32 { 1 }\n'])
})

test('a manifest is read as TOML', () => {
  const server = `[package]
keywords = ["a", "b"]
name = "app-server" # its own
version = "0.0.0"

[lib]
path = "rust/lib.rs"

[workspace]
members = [
  "crates/*", # all of them
  'more',
]
`
  const root = create({
    'server/Cargo.toml': server,
    'server/rust/lib.rs': KEPT,
    'server/rust/text.rs': KEPT.replace('kept', 'in_text'),
    'server/crates/one/Cargo.toml': MANIFEST.replace('app-server', 'one'),
    'server/crates/two/Cargo.toml': MANIFEST.replace('app-server', 'two'),
    'server/crates/notes.txt': '',
    'server/more/Cargo.toml': MANIFEST.replace('app-server', 'more'),
  })
  const dirs = crateDirs(root, 'server').map((d) => d.slice(root.length))
  expect(dirs).toEqual(['/server', '/server/crates/one', '/server/crates/two', '/server/more'])
  expect(scanCrate(join(root, 'server'))?.exports.map((e) => e.wrapper)).toEqual([
    'app_server::__fyrqo_export_kept',
    'app_server::text::__fyrqo_export_in_text',
  ])
  const broken = create({ 'server/Cargo.toml': '[package\nname = "a"\n' })
  expect(() => crateDirs(broken, 'server')).toThrow('server/Cargo.toml: ')
})

test('brackets and quotes in the attributes of a struct change nothing about its fields', () => {
  const struct = (outer: string, inner: string) => `
${outer}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Coupon {
    ${inner}
    pub short_code: String,
    #[serde(rename = "percent off")]
    pub percent: u8,
}`
  const plain = scan(struct('', '')).structs
  expect(plain[0]?.fields.map((f) => f.name)).toEqual(['shortCode', 'percent off'])
  const noise = [
    '#[garde(pattern(r"^[A-Z]{2,8}$"))]',
    '#[schemars(regex(pattern = r#"^"\\d{4}"$"#), example = &["a", "}"])]',
    '#[doc = "a } b ] c ) d , e \\" f"]',
  ]
  for (const attribute of noise) {
    expect([attribute, scan(struct('', attribute)).structs]).toEqual([attribute, plain])
    expect([attribute, scan(struct(attribute, '')).structs]).toEqual([attribute, plain])
  }
})
