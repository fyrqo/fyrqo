/**
 * The last release of each package that moved into `fyrqo` (RFC 0010). Each one depends on `fyrqo` alone, its
 * entry points re-export the new import paths, and its README says where it went; installs keep working and
 * print the deprecation once `npm deprecate` has run. Entry points that have no public path in `fyrqo` (internal
 * parts such as the compiler) throw on import, with the reason.
 *
 *   bun scripts/publish-moved.ts [--out <dir>] [--version <x.y.z>]
 *
 * It only writes the packages (default `.publish/moved/<name>/`) and `deprecations.json` (the message for each,
 * for `npm deprecate`). It publishes nothing: that is done once, by hand, after the first one-package release.
 * The version defaults to fyrqo's, which is the version after the last one of these on npm.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { AREAS, type Area, oldPackage } from './areas.ts'

const root = join(import.meta.dir, '..')

/** Areas that never had a release of their own: nothing on npm to move. */
const NEVER_PUBLISHED: readonly string[] = ['@fyrqo/i18n']

/** Where each old entry point went, among fyrqo's public import paths. Missing: internal now. */
export const PUBLIC: Record<string, string> = {
  '@fyrqo/core': 'fyrqo',
  '@fyrqo/core/jsx-runtime': 'fyrqo/jsx-runtime',
  '@fyrqo/core/jsx-dev-runtime': 'fyrqo/jsx-dev-runtime',
  '@fyrqo/dom/navigation': 'fyrqo/navigation',
  '@fyrqo/fmt': 'fyrqo/fmt',
  '@fyrqo/image': 'fyrqo/image',
  '@fyrqo/openapi': 'fyrqo/openapi',
  '@fyrqo/openapi/client': 'fyrqo/client',
  '@fyrqo/realtime': 'fyrqo/realtime',
  '@fyrqo/realtime/client': 'fyrqo/realtime',
  '@fyrqo/router': 'fyrqo/router',
  '@fyrqo/server': 'fyrqo/server',
  '@fyrqo/store': 'fyrqo/store',
  '@fyrqo/adapter-aws-lambda': 'fyrqo/adapters/aws-lambda',
  '@fyrqo/adapter-bun': 'fyrqo/adapters/bun',
  '@fyrqo/adapter-cloudflare': 'fyrqo/adapters/cloudflare',
  '@fyrqo/adapter-cloudflare/runtime': 'fyrqo/adapters/cloudflare/runtime',
  '@fyrqo/adapter-deno': 'fyrqo/adapters/deno',
  '@fyrqo/adapter-netlify': 'fyrqo/adapters/netlify',
  '@fyrqo/adapter-node': 'fyrqo/adapters/node',
  '@fyrqo/adapter-rust': 'fyrqo/adapters/rust',
  '@fyrqo/adapter-static': 'fyrqo/adapters/static',
  '@fyrqo/adapter-utils': 'fyrqo/adapters/utils',
  '@fyrqo/adapter-vercel': 'fyrqo/adapters/vercel',
  '@fyrqo/target-tauri': 'fyrqo/tauri',
  '@fyrqo/target-tauri/client': 'fyrqo/tauri/client',
}

export interface Moved {
  name: string
  /** Old entry (`.`, `./runtime`) → the public path it re-exports, or `undefined` when it is internal now. */
  entries: Record<string, string | undefined>
  /** The `npm deprecate` message. */
  message: string
}

/** The packages that moved, with their entry points (JSON entries are left out: nothing imports them). */
export function movedPackages(): Moved[] {
  const out: Moved[] = []
  for (const area of Object.keys(AREAS) as Area[]) {
    const name = oldPackage(area)
    if (!name || NEVER_PUBLISHED.includes(name)) continue
    const subs = Object.keys(AREAS[area] as Record<string, string>).filter(
      (s) => !s.endsWith('.json'),
    )
    const entries: Record<string, string | undefined> = {}
    for (const sub of ['.', ...subs.map((s) => `./${s}`)])
      entries[sub] = PUBLIC[sub === '.' ? name : `${name}/${sub.slice(2)}`]
    const main = entries['.']
    out.push({
      name,
      entries,
      message: main
        ? `Moved into fyrqo: import from '${main}'`
        : 'Moved into fyrqo, where it is internal: use fyrqo and its public entry points (https://www.fyrqo.com/docs)',
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

const file = (entry: string): string =>
  entry === '.' ? 'index' : entry.slice(2).replaceAll('/', '-')

/** The files of one moved package, by path. */
export function packageFiles(m: Moved, version: string): Record<string, string> {
  const files: Record<string, string> = {}
  const exports: Record<string, { types: string; default: string }> = {}
  for (const [entry, target] of Object.entries(m.entries)) {
    const f = file(entry)
    exports[entry] = { types: `./${f}.d.ts`, default: `./${f}.js` }
    const specifier = `${m.name}${entry === '.' ? '' : entry.slice(1)}`
    if (target) {
      files[`${f}.js`] = `export * from '${target}'\n`
      files[`${f}.d.ts`] = `export * from '${target}'\n`
    } else {
      files[`${f}.js`] =
        `throw new Error(${JSON.stringify(`${specifier} moved into fyrqo (RFC 0010), where it is internal. Import fyrqo's public entry points instead: https://www.fyrqo.com/docs`)})\n`
      files[`${f}.d.ts`] = 'export {}\n'
    }
  }
  const pkg = {
    name: m.name,
    version,
    description: m.message,
    homepage: 'https://www.fyrqo.com',
    bugs: 'https://github.com/fyrqo/fyrqo/issues',
    type: 'module',
    sideEffects: false,
    license: 'MIT',
    repository: {
      type: 'git',
      url: 'git+https://github.com/fyrqo/fyrqo.git',
      directory: 'packages/fyrqo',
    },
    exports,
    dependencies: { fyrqo: `^${version}` },
    publishConfig: { access: 'public' },
  }
  files['package.json'] = `${JSON.stringify(pkg, null, 2)}\n`
  const rows = Object.entries(m.entries).map(
    ([entry, target]) =>
      `| \`${m.name}${entry === '.' ? '' : entry.slice(1)}\` | ${target ? `\`${target}\`` : 'internal to fyrqo now'} |`,
  )
  files['README.md'] = `# ${m.name}

**Moved into [\`fyrqo\`](https://www.npmjs.com/package/fyrqo).** Fyrqo is one package now
([RFC 0010](https://github.com/fyrqo/fyrqo/blob/main/docs/rfcs/0010-one-package.md)). This last release only
re-exports the new import path, so apps keep working; it gets no updates.

| Before | Import instead |
| --- | --- |
${rows.join('\n')}

Then remove \`${m.name}\` from your \`package.json\`: \`fyrqo\` is the only dependency an app needs.
`
  return files
}

if (import.meta.main) {
  const flag = (name: string): string | undefined => {
    const i = process.argv.indexOf(name)
    return i > 0 ? process.argv[i + 1] : undefined
  }
  const out = resolve(flag('--out') ?? join(root, '.publish', 'moved'))
  const version =
    flag('--version') ??
    (JSON.parse(readFileSync(join(root, 'packages', 'fyrqo', 'package.json'), 'utf8'))
      .version as string)
  rmSync(out, { recursive: true, force: true })
  const moved = movedPackages()
  for (const m of moved) {
    const dir = join(out, m.name)
    mkdirSync(dir, { recursive: true })
    for (const [f, text] of Object.entries(packageFiles(m, version)))
      writeFileSync(join(dir, f), text)
    copyFileSync(join(root, 'packages', 'fyrqo', 'LICENSE'), join(dir, 'LICENSE'))
  }
  const deprecations = moved.map((m) => ({ name: m.name, version, message: m.message }))
  writeFileSync(join(out, 'deprecations.json'), `${JSON.stringify(deprecations, null, 2)}\n`)
  console.log(`Wrote ${moved.length} moved packages at ${version} into ${out} (nothing published).`)
}
