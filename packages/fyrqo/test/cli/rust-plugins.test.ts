import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { findCrates } from '../../src/cli/crates.ts'
import { rustPlugins } from '../../src/cli/plugins.ts'
import { checkPortable, writeRustCrate } from '../../src/cli/rust.ts'
import { RUST_HOOKS, readRustHalves, rustHalves } from '../../src/cli/rust-plugins.ts'
import { readRust } from '../../src/cli/rust-source.ts'
import { s } from '../../src/openapi/schema.ts'
import type { Plugin } from '../../src/server/plugins.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)
const repo = join(import.meta.dir, '..', '..', '..', '..')

/** The methods found for each plugin of a crate with these files (`module: source`), by the function's name. */
const methods = (files: Record<string, string>): Record<string, readonly string[] | undefined> =>
  Object.fromEntries(
    rustHalves(
      Object.entries(files).map(([module, source]) =>
        readRustHalves(readRust(source), (name) => `app::${module}::${name}`),
      ),
    ).map((h) => [h.maker.replace('__fyrqo_export_', ''), h.methods]),
  )
const maker = (name: string, type: string): string =>
  `#[fyrqo::plugin]\npub fn ${name}(options: Options) -> ${type} { ${type} { options } }\n`

describe('the methods of a Rust half, read from its crate', () => {
  test('those of the `impl fyrqo::Plugin` of the type the function gives', () => {
    const found = methods({
      login: `${maker('login', 'Login')}
/// \`impl fyrqo::Plugin for Login { fn after() {} }\` in a comment is no code.
impl Login { fn after(&self) {} }
impl fyrqo::Plugin for Login {
    fn name(&self) -> &str { "login" }
    // fn on_start() { … }
    fn before<'a>(&'a self, ctx: &'a Arc<Ctx>, rule: &'a Value) -> BoxFuture<'a, Result<Before>> {
        fn derive() {}
        let texts = ("}} fn on_stop() {", '"', '{', '\\'', r#"" } fn routes() {"#);
        Box::pin(async move { Ok(Before::Next(Value::Undefined)) })
    }
}
impl fyrqo::Plugin for Other { fn after() {} }
`,
    })
    expect(found).toEqual({ 'app::login::login': ['name', 'before'] })
  })

  test('with generics, a `where`, a path, attributes, and an impl in another file', () => {
    const found = methods({
      a: `#[ fyrqo :: plugin ]
#[allow(dead_code)]
pub fn stores<'a>(options: fn(u8) -> u8) -> crate::b::Stores<Memory>
where Memory: Store { todo() }`,
      b: `impl<S: Store + 'static> ::fyrqo::plugin::Plugin for super::b::Stores<S>
where
    S: Clone,
{
    #[inline]
    fn derive<'a>(&'a self) {}
    fn on_start<'a>(&'a self) {}
}`,
    })
    expect(found).toEqual({ 'app::a::stores': ['derive', 'on_start'] })
  })

  test('of the type in the same file, when two modules have one of that name', () => {
    const half = (name: string, method: string) =>
      `${maker(name, 'Guard')}impl Plugin for Guard { fn ${method}() {} }`
    expect(methods({ a: half('one', 'before'), b: half('two', 'after') })).toEqual({
      'app::a::one': ['before'],
      'app::b::two': ['after'],
    })
  })

  test('of the type that its code names, when the function says only `impl fyrqo::Plugin`', () => {
    const hidden = (type: string, body: string) =>
      `#[fyrqo::plugin]\npub fn audit() -> ${type} { ${body} }\n`
    const audit = 'impl fyrqo::Plugin for Audit { fn after() {} }\n'
    const found = { 'app::a::audit': ['after'] }
    expect(methods({ a: hidden('impl fyrqo::Plugin', 'Audit') + audit })).toEqual(found)
    const boxed = hidden('Box<dyn Plugin>', 'let on = true; Box::new(Audit { on })')
    expect(methods({ a: boxed + audit, b: maker('login', 'Login') })).toEqual({
      ...found,
      'app::b::login': undefined,
    })
    const elsewhere = hidden('impl fyrqo::Plugin', 'shared::login()')
    expect(methods({ a: elsewhere + audit })).toEqual({ 'app::a::audit': undefined })
  })

  test('none when the source does not show them', () => {
    const helper = 'impl Plugin for Audit { fn name() {} }\n'
    const login = maker('login', 'Login')
    const cases = {
      'a type of another crate': maker('login', 'acme::Login'),
      'another name for a type': `pub type Login = acme::Login<Pg>;\n${login}`,
      'the trait under another name': `use fyrqo::Plugin as Hooks;\n${login}impl Hooks for Login { fn before() {} }`,
      'a macro in the impl': `${login}impl Plugin for Login { fn name() {} acme::hooks! { before } }`,
      'a macro that writes the impl': `${login}acme::plugin!(Login, before);`,
      'an attribute that adds to it': `${login}#[acme::guarded([before])]\nimpl Plugin for Login { fn name() {} }`,
      'a method that a feature adds': `${login}impl Plugin for Login { #[cfg(feature = "a")] fn before() {} }`,
      'one impl for each feature': `${login}#[cfg(a)]\nimpl Plugin for Login { fn before() {} }\n#[cfg(not(a))]\nimpl Plugin for Login { fn name() {} }`,
    }
    for (const [name, source] of Object.entries(cases))
      expect([name, methods({ a: source + helper })]).toEqual([
        name,
        { 'app::a::login': undefined },
      ])
  })

  test('in code that looks like something else', () => {
    const login = maker('login', 'Login')
    const cases = {
      'a comment in a comment': `${login}impl Plugin for Login { /* /* fn a() { */ } } */ fn before() {} }`,
      'a value among the generics': `${maker('login', 'Login<{ SIZE }>')}impl Plugin for Login<{ SIZE }> { fn before() {} }`,
      'a function type in the `where`': `#[fyrqo::plugin]\npub fn login<F>(f: F) -> Login<F> where F: Fn(&str) -> bool { Login { f } }\nimpl<F> Plugin for Login<F> { fn before() {} }`,
      'a trait of that name in another crate': `${login}impl tower::Plugin for Login { fn build() {} }\nimpl fyrqo::Plugin for Login { fn before() {} }`,
    }
    for (const [name, source] of Object.entries(cases))
      expect([name, methods({ a: source })]).toEqual([name, { 'app::a::login': ['before'] }])
  })
})

test('every hook of definePlugin() has its method in the Rust trait, and the other way round', () => {
  const source = readFileSync(join(repo, 'crates/fyrqo/src/plugin.rs'), 'utf8')
  const trait = /pub trait Plugin[^{]*\{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
  const found = Array.from(trait.matchAll(/^ {4}fn (\w+)/gm), ([, name]) => name)
  expect(found).toEqual(['name', ...Object.values(RUST_HOOKS)])
})

describe('a Rust build compares the two halves of a plugin', () => {
  const half = (methods?: string[]) => [
    { plugins: [{ maker: 'app::__fyrqo_export_login', ...(methods && { methods }) }] },
  ]
  /** The warnings, and the error if there is one, for a plugin whose Rust half has `methods`. */
  const compare = (hooks: Partial<Plugin>, methods?: string[]): string[] => {
    const said: string[] = []
    const plugin = { name: 'login', ...hooks, rust: { plugin: 'app::login' } }
    try {
      rustPlugins([plugin], half(methods), (m) => said.push(m))
    } catch (e) {
      said.push(e instanceof Error ? e.message : String(e))
    }
    return said
  }
  const before = () => undefined
  const after = () => undefined
  const rules = s.object({ required: s.boolean() })

  test('it stops for a missing `before`', () => {
    expect(compare({ before, after, rules }, ['name', 'after'])).toEqual([
      '[fyrqo] plugin login: its Rust half `app::login` has no `before`, so the Rust server would let through what the TypeScript half refuses. Write `fn before` in its `impl fyrqo::Plugin`: https://www.fyrqo.com/docs/plugins#rust',
    ])
    expect(compare({ before }, ['name', 'before'])).toEqual([])
  })

  test('it stops when nothing in the Rust half reads the rule', () => {
    expect(compare({ after, rules }, ['name', 'derive'])).toEqual([
      '[fyrqo] plugin login: its Rust half `app::login` has no `after`, so nothing on the Rust server would read `rules.login`. Write `fn after` in its `impl fyrqo::Plugin`: https://www.fyrqo.com/docs/plugins#rust',
    ])
    expect(compare({ after, rules }, ['name', 'after'])).toEqual([])
  })

  test('it warns for the other hooks', () => {
    const hooks = { before, after, derive: () => ({}), routes: {}, onStart() {}, onStop() {} }
    expect(compare(hooks, ['name', 'before', 'derive'])).toEqual([
      'plugin login: its Rust half `app::login` has no `after`, `routes`, `on_start`, `on_stop`: the Rust server does nothing for them',
    ])
    expect(compare({ after }, ['name'])).toEqual([
      'plugin login: its Rust half `app::login` has no `after`: the Rust server does nothing for it',
    ])
    expect(compare(hooks, ['name', ...Object.values(RUST_HOOKS)])).toEqual([])
  })

  test('it warns when it can’t read the Rust half', () => {
    expect(compare({ before, after })).toEqual([
      'plugin login: its Rust half `app::login` has no `impl fyrqo::Plugin` that the build can read. Check that it has every hook of the TypeScript half: `before`, `after`',
    ])
    // Only build steps: the server runs nothing of it on either runtime.
    expect(compare({ build: { files: () => ({}) } })).toEqual([])
  })

  test('in an app: the Rust build and the check that `fyrqo dev` makes stop, before cargo runs', async () => {
    const app = (methods: string, options: string) =>
      linkFyrqo(
        create({
          'fyrqo.config.ts': `import { login } from './src/login.ts'\nexport default { plugins: [login()], ${options} }\n`,
          'src/login.ts': `import { definePlugin } from 'fyrqo/server'
export const login = () => definePlugin({
  name: 'login',
  before: () => new Response('', { status: 401 }),
  after: () => {},
  rust: { plugin: 'server::login' },
})
`,
          'src/routes/+page.tsx': 'export default () => <p>the page</p>\n',
          'server/Cargo.toml': '[package]\nname = "server"\nversion = "0.1.0"\n',
          'server/src/lib.rs': `${maker('login', 'Login')}impl fyrqo::Plugin for Login { ${methods} }\n`,
        }),
      )
    const load = (methods: string, options: string) =>
      loadConfig(app(`fn name() {} ${methods}`, options))
    const why = 'plugin login: its Rust half `server::login` has no `before`, so the Rust server'
    const rust = "backend: { runtime: 'rust' }"

    const without = await load('fn after() {}', rust)
    await expect(writeRustCrate(without, () => {})).rejects.toThrow(why)
    expect(await checkPortable(without)).toContain(why)
    expect(await checkPortable(await load('fn after() {}', 'portable: true'))).toContain(why)
    expect(await checkPortable(await load('fn after() {}', 'port: 3000'))).toBeNull()

    const said: string[] = []
    const has = await load('fn before() {}', rust)
    await writeRustCrate(has, (m) => said.push(m))
    expect(said).toEqual([
      'rust: plugin login: its Rust half `server::login` has no `after`: the Rust server does nothing for it',
    ])
    expect(await checkPortable(has)).toBeNull()
  })

  test('the examples have both halves of every hook', async () => {
    const { tenant } = await import(join(repo, 'examples/rust-app/src/plugins/tenant.ts'))
    const { stamp } = await import(join(repo, 'examples/services/src/lib/stamp.ts'))
    const pairs = [
      { app: 'examples/rust-app', crate: 'server', plugin: tenant({ header: 'x-tenant-id' }) },
      { app: 'examples/services/services/search', crate: 'crate', plugin: stamp({ service: 'a' }) },
    ]
    for (const { app, crate, plugin } of pairs) {
      const said: string[] = []
      const found = rustPlugins([plugin], findCrates(join(repo, app), crate), (m) => said.push(m))
      expect(found.map((p) => p.name)).toEqual([plugin.name])
      expect(said).toEqual([])
    }
  })
})
