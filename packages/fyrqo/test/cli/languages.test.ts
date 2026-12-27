/** Where functions of other languages run (RFC 0046): the one table that says it, and the build that knows no language. */
import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BunPlugin } from 'bun'
import { build } from '../../src/cli/build.ts'
import { type Adapter, loadConfig } from '../../src/cli/config.ts'
import {
  checkSystem,
  foreignPages,
  foreignSystem,
  hostOf,
  placeOf,
} from '../../src/cli/languages/hosts.ts'
import { LANGUAGES } from '../../src/cli/languages/index.ts'
import {
  choiceLine,
  choose,
  HOSTS,
  type Host,
  type Language,
  type OnHost,
  type OnSystem,
} from '../../src/cli/languages/matrix.ts'
import { SYSTEMS, type System, systemOf, thisSystem } from '../../src/cli/languages/systems.ts'
import { languageTables } from '../../src/cli/languages/table.ts'
import { addonEnv } from '../../src/cli/rust.ts'
import { scriptJson } from '../../src/config/text.ts'
import { island, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const everywhere = <K extends string, V>(keys: readonly K[], value: V): Record<K, V> =>
  Object.assign({}, ...keys.map((key) => ({ [key]: value })))
const hosts = Object.keys(HOSTS).filter((name): name is Host => name in HOSTS)

/** A language that no other file of Fyrqo has heard of: `shout:hello` is `src/hello.shout`, a text in capitals. */
const shout: Language = {
  name: 'Shout',
  scheme: 'shout:',
  hosts: {
    ...everywhere<Host, OnHost>(hosts, { forms: ['program', 'wasm'], tried: true }),
    cloudflare: { none: 'Shout is too loud for it' },
    browser: { none: 'Shout runs on servers' },
    rust: { forms: ['program'], tried: true, except: { 'windows-x64': 'It has no socket there' } },
  },
  systems: {
    ...everywhere<System, OnSystem>(SYSTEMS, { tried: true }),
    'macos-x64': { tried: false },
    'macos-arm64': { none: 'Shout has no native form for macos-arm64' },
  },
  lacks: (system, machine) =>
    system === machine ? undefined : `no Shout for ${system} is on this machine`,
  open: async ({ config, choice }) => {
    const files = new Set<string>()
    const server: BunPlugin = {
      name: 'shout',
      setup(build) {
        build.onResolve({ filter: /^shout:/ }, ({ path }) => ({
          path: join(config.srcDir, `${path.slice('shout:'.length)}.shout`),
        }))
        build.onLoad({ filter: /\.shout$/ }, ({ path }) => {
          files.add(path)
          const text = readFileSync(path, 'utf8').trim().toUpperCase()
          return {
            contents: `export const say = async () => ${scriptJson(text)}`,
            loader: 'js',
          }
        })
      },
    }
    return {
      server,
      problem: () =>
        [...files].some((f) => readFileSync(f, 'utf8').includes('whisper'))
          ? 'Shout can’t whisper'
          : undefined,
      lines: () => [...files].map(() => choiceLine('hello.shout', choice())),
    }
  },
}

const APP = {
  'package.json': '{"type":"module"}',
  'src/hello.shout': 'hello',
  'src/routes/api/+server.ts': `import { say } from 'shout:hello'
export const GET = async () => new Response(await say())
`,
}

describe('a made-up language', () => {
  const made = async (files: Record<string, string>, adapter?: Adapter) => {
    const config = await loadConfig(create(files), 'production')
    return build({ ...config, ...(adapter ? { adapter } : {}) }, { languages: [shout] })
  }

  test('is one entry: the build compiles, calls and names it', async () => {
    const log: string[] = []
    const before = console.log
    console.log = (line: string) => void log.push(line)
    try {
      const { serverEntry } = await made(APP)
      const { handler } = await import(serverEntry)
      const answer: Response = await handler(new Request('http://app.test/api'))
      expect(await answer.text()).toBe('HELLO')
    } finally {
      console.log = before
    }
    expect(log).toContain(
      thisSystem() === 'macos-arm64'
        ? '  hello.shout: WebAssembly (Shout has no native form for macos-arm64)'
        : `  hello.shout: program (${thisSystem()})`,
    )
  })

  test('stops the build with its own reason', async () => {
    const error = await made({ ...APP, 'src/hello.shout': 'whisper' }).catch(String)
    expect(error).toContain('Shout can’t whisper')
  })

  test('is refused in an island when the browser has no form of it', async () => {
    const error = await made({
      ...APP,
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island("import { say } from 'shout:hello'", '').replace(
        '() => {}',
        '() => say()',
      ),
    }).catch(String)
    expect(error).toContain("`shout:hello` runs on the server; islands can't import it")
  })

  test('has its tables in the guide', () => {
    const text = languageTables(shout)
    expect(text).toContain('| Cloudflare | No: Shout is too loud for it. |')
    expect(text).toContain('| `macos-arm64` | No: Shout has no native form for macos-arm64. |')
    expect(text).toContain('| `macos-x64` | Not tried yet |')
  })
})

describe('the choice', () => {
  const linux = { machine: 'linux-x64', system: 'linux-x64' } as const

  test('is the first form that the host, the system and this machine have', () => {
    expect(choose(shout, { host: 'bun', ...linux })).toEqual({
      form: 'program',
      system: 'linux-x64',
    })
    expect(choose(shout, { host: 'bun', machine: 'linux-x64', system: 'linux-arm64' })).toEqual({
      form: 'wasm',
      why: 'no Shout for linux-arm64 is on this machine',
    })
    expect(choose(shout, { host: 'bun', machine: 'macos-x64', system: 'macos-x64' })).toEqual({
      form: 'wasm',
      why: 'Shout is not tried on macos-x64 yet',
    })
  })

  test('takes what nobody has tried when there is nothing else', () => {
    expect(choose(shout, { host: 'rust', machine: 'macos-x64', system: 'macos-x64' })).toEqual({
      form: 'program',
      system: 'macos-x64',
    })
  })

  test('without a form is an error that says why, and what to do', () => {
    const at = (place: Parameters<typeof choose>[1]) => () => choose(shout, place)
    expect(at({ host: 'cloudflare' })).toThrow('Shout is too loud for it')
    expect(at({ host: 'rust', system: 'windows-x64', machine: 'windows-x64' })).toThrow(
      'It has no socket there',
    )
    expect(at({ host: 'rust', system: 'linux-arm64', machine: 'linux-x64' })).toThrow(
      'no Shout for linux-arm64 is on this machine. Build on linux-arm64, for example while its container image is made',
    )
  })

  test('for the system that a host is known to have is one for this machine when it has no other', () => {
    const place = { host: 'rust', system: 'linux-x64', machine: 'linux-arm64' } as const
    expect(choose(shout, { ...place, assumed: true })).toEqual({
      form: 'program',
      system: 'linux-arm64',
      why: 'no Shout for linux-x64 is on this machine',
    })
  })
})

describe('the languages of Fyrqo', () => {
  const [rust, duoryn] = LANGUAGES
  if (!rust || !duoryn) throw new Error('two languages')
  /** Every host and system, as a build on a Linux machine takes them. */
  const forms = (language: Language): Record<string, string> =>
    Object.fromEntries(
      hosts.flatMap((host) =>
        (['linux-x64', 'macos-arm64', 'windows-x64'] as const).map((system) => {
          try {
            return [`${host} ${system}`, choose(language, { host, system, machine: system }).form]
          } catch {
            return [`${host} ${system}`, 'none']
          }
        }),
      ),
    )

  test('Rust is a part of the server everywhere but on edge hosts, as it was', () => {
    const wasm = ['cloudflare', 'cloudflare-rust', 'vercel', 'edge']
    for (const [place, form] of Object.entries(forms(rust))) {
      const [host = ''] = place.split(' ')
      expect([place, form]).toEqual([
        place,
        host === 'browser' ? 'none' : wasm.includes(host) ? 'wasm' : 'in process',
      ])
    }
  })

  test('Duoryn is a program on Linux x86-64 where a server can start one', () => {
    const all = forms(duoryn)
    const of = (form: string) => Object.keys(all).filter((place) => all[place] === form)
    expect(of('program')).toEqual(['bun linux-x64', 'node linux-x64', 'deno linux-x64'])
    expect(all['node macos-arm64']).toBe('wasm')
  })

  test('Duoryn is a part of every program in Rust, on every system', () => {
    for (const [place, form] of Object.entries(forms(duoryn))) {
      const [host = ''] = place.split(' ')
      const inRust = ['rust', 'cloudflare-rust', 'tauri'].includes(host)
      expect([place, form === 'inside']).toEqual([place, inRust])
    }
  })

  test('a function that needs more than that has the next form, or none with the reason', () => {
    const next = (host: Host, system: System) =>
      choose(duoryn, { host, system, machine: system }, 'inside').form
    expect(next('rust', 'linux-x64')).toBe('program')
    // There JavaScript beside the server calls it.
    expect(next('rust', 'macos-arm64')).toBe('beside')
    expect(() => next('rust', 'windows-x64')).toThrow(/On Windows no JavaScript runs beside/)
    expect(() => next('tauri', 'linux-x64')).toThrow(/Tauri app.* has no other form for it/)
  })

  test('every host and system has an entry, and those without a form say why', () => {
    for (const { hosts: on, systems } of LANGUAGES) {
      expect(Object.keys(on).sort()).toEqual([...hosts].sort())
      expect(Object.keys(systems).sort()).toEqual([...SYSTEMS].sort())
      for (const entry of [...Object.values(on), ...Object.values(systems)])
        if ('none' in entry) expect(entry.none.length).toBeGreaterThan(10)
    }
  })
})

describe('the system', () => {
  const adapter = (name: string, more: Partial<Adapter> = {}): Adapter => ({
    name,
    build: async () => {},
    ...more,
  })
  const ts = { runtime: 'ts' } as const

  test('of a machine is told by its platform, processor and C library', () => {
    const no = () => false
    expect(systemOf('linux', 'x64', no)).toBe('linux-x64')
    expect(systemOf('linux', 'arm64', (f) => f === '/etc/alpine-release')).toBe('linux-arm64-musl')
    // Debian with musl's compiler beside glibc.
    const both = ['/lib/ld-musl-x86_64.so.1', '/lib64/ld-linux-x86-64.so.2']
    expect(systemOf('linux', 'x64', (f) => both.includes(f))).toBe('linux-x64')
    expect(systemOf('linux', 'x64', (f) => f === both[0])).toBe('linux-x64-musl')
    expect(systemOf('darwin', 'arm64')).toBe('macos-arm64')
    expect(systemOf('win32', 'x64')).toBe('windows-x64')
    expect(systemOf('freebsd', 'x64')).toBeUndefined()
  })

  describe('with musl gets an addon that uses the C library of Node', () => {
    const FLAG = '-C target-feature=-crt-static'
    const FOR_TARGET = 'CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_RUSTFLAGS'
    const env = (set: Record<string, string>) => addonEnv('linux-arm64-musl', set)

    test('and no other system does', () => {
      expect(env({})).toEqual({ [FOR_TARGET]: FLAG })
      expect(addonEnv('linux-arm64', { RUSTFLAGS: '-g' })).toEqual({})
      expect(addonEnv(undefined, {})).toEqual({})
    })

    test('beside the flags that are set for the target', () => {
      expect(env({ [FOR_TARGET]: '-C strip=symbols' })).toEqual({
        [FOR_TARGET]: `-C strip=symbols ${FLAG}`,
      })
    })

    test('beside RUSTFLAGS, which cargo reads in place of those for the target', () => {
      expect(env({ RUSTFLAGS: '-g', [FOR_TARGET]: '-O' })).toEqual({ RUSTFLAGS: `-g ${FLAG}` })
      expect(env({ RUSTFLAGS: '' })).toEqual({ RUSTFLAGS: FLAG })
    })

    test('beside CARGO_ENCODED_RUSTFLAGS, which cargo reads in place of all others', () => {
      const encoded = '--cfg\x1fa b'
      expect(env({ CARGO_ENCODED_RUSTFLAGS: encoded, RUSTFLAGS: '-g' })).toEqual({
        CARGO_ENCODED_RUSTFLAGS: `${encoded}\x1f-C\x1ftarget-feature=-crt-static`,
      })
      expect(env({ CARGO_ENCODED_RUSTFLAGS: '' })).toEqual({
        CARGO_ENCODED_RUSTFLAGS: '-C\x1ftarget-feature=-crt-static',
      })
    })
  })

  test('is what the config says, then the host, then this machine', () => {
    const netlify = adapter('fyrqo/adapters/netlify', { system: 'linux-x64' })
    const config = { adapter: undefined, backend: ts }
    expect(placeOf(config, 'macos-arm64')).toEqual({
      host: 'bun',
      system: 'macos-arm64',
      machine: 'macos-arm64',
    })
    expect(placeOf({ ...config, adapter: netlify }, 'macos-arm64')).toEqual({
      host: 'netlify',
      system: 'linux-x64',
      machine: 'macos-arm64',
      assumed: true,
    })
    const said = {
      adapter: adapter('fyrqo/adapters/node'),
      backend: { ...ts, system: 'linux-arm64' },
    } as const
    expect(placeOf(said, 'macos-arm64').system).toBe('linux-arm64')
    expect(foreignSystem(config)).toBeUndefined()
  })

  test('can be named only where there is one to choose', () => {
    const cloudflare = adapter('fyrqo/adapters/cloudflare', { serverTarget: 'browser' })
    expect(() => checkSystem(cloudflare, { ...ts, system: 'linux-x64' })).toThrow(
      "[fyrqo] Cloudflare: a build for it has no system to choose. Leave out `system: 'linux-x64'` (or `--system`).",
    )
    const netlify = adapter('fyrqo/adapters/netlify', { system: 'linux-x64' })
    expect(() => checkSystem(netlify, { ...ts, system: 'linux-arm64' })).toThrow(
      'runs on linux-x64',
    )
    checkSystem(netlify, { ...ts, system: 'linux-x64' })
    checkSystem(cloudflare, ts)
  })

  test('comes from the command before the config, and has to be one of the list', async () => {
    const root = create({
      'fyrqo.config.ts': "export default { backend: { system: 'linux-arm64' } }",
      'src/routes/+page.tsx': PAGE,
    })
    const { backend } = await loadConfig(root, 'production')
    expect(backend.system).toBe('linux-arm64')
    const over = await loadConfig(root, 'production', { system: 'windows-x64' })
    expect(over.backend.system).toBe('windows-x64')
    await expect(loadConfig(root, 'production', { system: 'linux' })).rejects.toThrow(
      '[fyrqo] Invalid --system "linux": expected linux-x64 or linux-arm64',
    )
  })

  test('that this machine is not is named when a page can not be made here', () => {
    const error = new Error('Prerendering /made returned 500')
    const system = thisSystem() === 'linux-arm64' ? 'linux-x64' : 'linux-arm64'
    expect(foreignPages({ backend: { runtime: 'ts', system } }).bind(null, error)).toThrow(
      `Prerendering /made returned 500. The server is for ${system}: a page that needs`,
    )
    expect(foreignPages({ backend: { runtime: 'ts' } }).bind(null, error)).toThrow(error)
  })

  test('decides the host, also for an adapter that is not one of Fyrqo', () => {
    const of = (name: string, runtime: 'ts' | 'rust', serverTarget?: 'browser') =>
      hostOf({ adapter: adapter(name, serverTarget ? { serverTarget } : {}), backend: { runtime } })
    expect(of('fyrqo/adapters/deno', 'ts')).toBe('deno')
    expect(of('mine', 'ts')).toBe('other')
    expect(of('mine', 'ts', 'browser')).toBe('edge')
    expect(of('fyrqo/adapters/rust', 'rust')).toBe('rust')
    expect(of('fyrqo/adapters/cloudflare', 'rust', 'browser')).toBe('cloudflare-rust')
    expect(of('fyrqo/tauri', 'rust')).toBe('tauri')
    expect(of('fyrqo/tauri', 'ts')).toBe('static')
  })

  test('is asked for a host without a server: no other file of the CLI knows such an adapter by name', () => {
    const cli = join(import.meta.dir, '../../src/cli')
    // `one-package.ts` has the paths that old names moved to.
    const own = ['languages/hosts.ts', 'one-package.ts']
    const named = [...new Bun.Glob('**/*.ts').scanSync(cli)].filter(
      (file) =>
        !own.includes(file) &&
        readFileSync(join(cli, file), 'utf8').includes("'fyrqo/adapters/static'"),
    )
    expect(named).toEqual([])
  })
})
