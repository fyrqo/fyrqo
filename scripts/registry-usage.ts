/**
 * Which real apps use what `fyrqo` offers (`bun scripts/registry.ts --usage`): per public entry point of the
 * package (its `exports`) and per export of each, the apps that import it; then the exports no real app uses, and
 * the Prismora elements and stylesheets the apps use. The apps are the examples, the starter of `bun create
 * fyrqo`, and the checkouts of `CONSUMERS` beside this one when they are there (read, never written). Nothing of
 * this goes into `scripts/registry.json`: CI has none of those checkouts.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { parseSync } from 'oxc-parser'
import { CONSUMERS } from './registry.config.ts'
import { workspace } from './registry.ts'

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** One app: its name, where it is, and its files (relative to `dir`). */
export interface App {
  name: string
  dir: string
  files: string[]
}

/** An export of an entry point: its name, and whether only a type check sees it. */
export interface Export {
  name: string
  type: boolean
}

/** What an app uses of Prismora. */
export interface Prismora {
  elements: Set<string>
  modules: Set<string>
  stylesheets: Set<string>
}

export interface Usage {
  apps: App[]
  /** Checkouts of `CONSUMERS` that are not beside this one. */
  absent: string[]
  /** Entry point (`fyrqo/server`) → its exports. */
  entries: Map<string, Export[]>
  /** `entry name` → the apps that import it (`*` for a namespace import or a side effect). */
  used: Map<string, Set<string>>
  /** App → the Prismora elements it draws (`<pm-x>`), the modules and the stylesheets it imports. */
  prismora: Map<string, Prismora>
}

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/
const MARKUP = /\.(?:[cm]?[jt]sx?|html|css|md)$/

/** The files of a folder as git sees them (tracked and new, not ignored). */
function gitFiles(dir: string): string[] {
  const r = Bun.spawnSync(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return r.exitCode === 0
    ? r.stdout
        .toString()
        .split('\0')
        .filter((f) => f && existsSync(join(dir, f)))
    : []
}

/** The exports of an entry file, following `export * from` through the workspace. */
function exportsOf(
  file: string,
  root: string,
  resolve: (spec: string, from: string) => string | undefined,
  seen = new Set<string>(),
): Export[] {
  if (seen.has(file) || !existsSync(join(root, file))) return []
  seen.add(file)
  const { module } = parseSync(file, readFileSync(join(root, file), 'utf8'))
  const out: Export[] = []
  for (const e of module.staticExports)
    for (const entry of e.entries) {
      if (entry.exportName.kind === 'Name' && entry.exportName.name)
        out.push({ name: entry.exportName.name, type: entry.isType })
      else if (entry.exportName.kind === 'Default') out.push({ name: 'default', type: false })
      else if (entry.importName.kind === 'AllButDefault' && entry.moduleRequest) {
        const target = resolve(entry.moduleRequest.value, file)
        if (target) out.push(...exportsOf(target, root, resolve, seen))
      }
    }
  return out
}

/** The apps: the examples, the starter, and the checkouts of `CONSUMERS` that are here. */
export function apps(
  root: string,
  files: string[],
  config = CONSUMERS,
): { apps: App[]; absent: string[] } {
  const found: App[] = []
  const inRepo = (dir: string, name: string): void => {
    const own = files.filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1))
    if (own.length) found.push({ name, dir: join(root, dir), files: own })
  }
  for (const f of files) {
    const example = /^examples\/([^/]+)\/package\.json$/.exec(f)?.[1]
    if (example) inRepo(`examples/${example}`, `examples/${example}`)
  }
  inRepo('packages/create-fyrqo/template', 'create-fyrqo template')
  const absent: string[] = []
  for (const [name, c] of Object.entries(config)) {
    const repo = c.repo.map((r) => join(root, '..', r)).find((d) => existsSync(d))
    if (!repo) {
      absent.push(`${name} (${c.repo.map((r) => `../${r}`).join(' or ')})`)
      continue
    }
    const all = gitFiles(repo)
    // A checkout of several apps (one folder with a package.json each), or one app.
    const sub = [
      ...new Set(all.filter((f) => /^[^/]+\/package\.json$/.test(f)).map((f) => posix.dirname(f))),
    ]
    if (sub.length && !all.includes('package.json'))
      for (const s of sub.sort())
        found.push({
          name: `${name} ${s}`,
          dir: join(repo, s),
          files: all.filter((f) => f.startsWith(`${s}/`)).map((f) => f.slice(s.length + 1)),
        })
    else found.push({ name, dir: repo, files: all })
  }
  return { apps: found, absent }
}

/** A public entry point of `fyrqo`: the file it resolves to, and its exports, by name. */
export interface Entry {
  file: string
  exports: Export[]
}

/**
 * The public entry points of the `fyrqo` package (its `exports`, as `fyrqo/server`) and the exports of each,
 * found by following the entry file's `export … from` through the workspace. The one list of what the package
 * offers: `--usage` reports on it and `scripts/public-types.test.ts` wants a type test for each of it.
 */
export function publicEntries(
  root: string,
  ws: ReturnType<typeof workspace> = workspace(root),
): { name: string; entries: Map<string, Entry> } {
  const manifest: unknown = JSON.parse(
    readFileSync(join(root, 'packages', 'fyrqo', 'package.json'), 'utf8'),
  )
  const name = isRecord(manifest) && typeof manifest.name === 'string' ? manifest.name : 'fyrqo'
  const exportsMap = isRecord(manifest) && isRecord(manifest.exports) ? manifest.exports : {}
  const entries = new Map<string, Entry>()
  for (const key of Object.keys(exportsMap)) {
    if (key.includes('*') || key.endsWith('.json')) continue
    const spec = key === '.' ? name : `${name}/${key.slice(2)}`
    const file = ws.resolve(spec, 'package.json')
    if (!file) throw new Error(`${spec}: its entry in package.json resolves to no file`)
    const unique = new Map(exportsOf(file, root, ws.resolve).map((e) => [e.name, e]))
    entries.set(spec, {
      file,
      exports: [...unique.values()].sort((a, b) => a.name.localeCompare(b.name)),
    })
  }
  return { name, entries }
}

/** What the apps use of `fyrqo` and of Prismora. */
export function usage(root: string, config = CONSUMERS): Usage {
  const ws = workspace(root)
  const pub = publicEntries(root, ws)
  const name = pub.name
  const entries = new Map([...pub.entries].map(([spec, e]) => [spec, e.exports]))
  const { apps: found, absent } = apps(root, ws.files, config)
  const used = new Map<string, Set<string>>()
  const use = (entry: string, what: string, app: string): void => {
    const key = `${entry} ${what}`
    const set = used.get(key) ?? new Set<string>()
    set.add(app)
    used.set(key, set)
  }
  const prismora = new Map<string, Prismora>()
  for (const app of found) {
    const pm: Prismora = { elements: new Set(), modules: new Set(), stylesheets: new Set() }
    prismora.set(app.name, pm)
    for (const f of app.files) {
      if (!MARKUP.test(f) || f.includes('node_modules/') || /(^|\/)(dist|build|\.fyrqo)\//.test(f))
        continue
      const source = readFileSync(join(app.dir, f), 'utf8')
      for (const m of source.matchAll(/<(pm-[a-z0-9]+(?:-[a-z0-9]+)*)/g))
        pm.elements.add(m[1] ?? '')
      for (const m of source.matchAll(/['"(](@prismora\/[^'")\s]+)/g)) {
        const spec = m[1] ?? ''
        if (/\.css$|\/css(\/|$)/.test(spec)) pm.stylesheets.add(spec)
        else pm.modules.add(spec)
      }
      if (!SCRIPT.test(f)) continue
      let parsed: ReturnType<typeof parseSync>
      try {
        parsed = parseSync(f, source)
      } catch {
        continue
      }
      const mine = (spec: string): boolean => spec === name || spec.startsWith(`${name}/`)
      for (const i of parsed.module.staticImports) {
        const spec = i.moduleRequest.value
        if (!mine(spec)) continue
        if (!i.entries.length) use(spec, '*', app.name)
        for (const e of i.entries)
          use(
            spec,
            e.importName.kind === 'Name' && e.importName.name
              ? e.importName.name
              : e.importName.kind === 'Default'
                ? 'default'
                : '*',
            app.name,
          )
      }
      for (const e of parsed.module.staticExports)
        for (const entry of e.entries)
          if (entry.moduleRequest && mine(entry.moduleRequest.value))
            use(
              entry.moduleRequest.value,
              entry.importName.kind === 'Name' && entry.importName.name
                ? entry.importName.name
                : '*',
              app.name,
            )
      // JSX compiles to calls into the JSX runtime (`jsxImportSource`).
      if (/\.[jt]sx$/.test(f)) use(`${name}/jsx-runtime`, '*', app.name)
    }
  }
  return { apps: found, absent, entries, used, prismora }
}

/** The report of `--usage`. */
export function report(u: Usage): string {
  const lines: string[] = []
  lines.push(`Real apps (${u.apps.length}): ${u.apps.map((a) => a.name).join(', ')}`)
  for (const a of u.absent) lines.push(`${a}: not here, not read`)
  const unused: string[] = []
  let total = 0
  for (const [entry, list] of u.entries) {
    const whole = u.used.get(`${entry} *`)
    const users = (e: Export): string[] =>
      [...new Set([...(u.used.get(`${entry} ${e.name}`) ?? []), ...(whole ?? [])])].sort()
    const usedHere = list.filter((e) => users(e).length > 0)
    lines.push('', `${entry}: ${usedHere.length} of ${list.length} exports used`)
    if (whole) lines.push(`  (all of it, through ${[...whole].sort().join(', ')})`)
    for (const e of list) {
      total++
      const by = users(e)
      if (by.length) {
        if (!whole) lines.push(`  ${e.name}${e.type ? ' (type)' : ''}: ${by.join(', ')}`)
      } else unused.push(`${entry} ${e.name}${e.type ? ' (type)' : ''}`)
    }
  }
  lines.push('', `Used by no real app (${unused.length} of ${total} exports):`)
  const byEntry = new Map<string, string[]>()
  for (const x of unused) {
    const [entry = '', ...rest] = x.split(' ')
    byEntry.set(entry, [...(byEntry.get(entry) ?? []), rest.join(' ')])
  }
  for (const [entry, names] of byEntry) lines.push(`  ${entry}: ${names.join(', ')}`)
  lines.push('', 'Prismora in these apps:')
  let any = false
  for (const [app, pm] of u.prismora) {
    const list = (set: Set<string>, what: string): string =>
      set.size ? `${what} ${[...set].sort().join(', ')}` : `no ${what}`
    if (pm.elements.size || pm.stylesheets.size) any = true
    lines.push(
      `  ${app}: ${list(pm.elements, 'elements')}; ${list(pm.stylesheets, 'stylesheets')}; ${list(pm.modules, 'other imports')}`,
    )
  }
  if (!any) lines.push('  No real app uses a Prismora element or stylesheet yet (a known gap).')
  else if (![...u.prismora.values()].some((pm) => pm.elements.size))
    lines.push('  No real app draws a Prismora element yet (a known gap): stylesheets only.')
  return lines.join('\n')
}
