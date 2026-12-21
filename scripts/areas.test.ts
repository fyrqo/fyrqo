/**
 * The area boundaries of `fyrqo` (docs/ARCHITECTURE.md), checked here now that they are folders, not packages
 * (RFC 0010): an area reaches another only through `#<area>` or one of its entries (`#dom/loader`), never through
 * its files, and never with `../` out of its own folder.
 */
import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import { AREA_NAMES, AREAS, type Area, importsMap, UNIMPORTED } from './areas.ts'

const PKG = join(import.meta.dir, '..', 'packages', 'fyrqo')
const SRC = join(PKG, 'src')

/** The area a file in `src/` belongs to. */
const areaOf = (file: string): Area | undefined => {
  const rel = relative(SRC, file)
  return AREA_NAMES.find((a) => rel === a || rel.startsWith(`${a}/`))
}

/** Every specifier a file imports, re-exports or loads with `import('…')`. */
const specifiers = (file: string): string[] => {
  const text = readFileSync(file, 'utf8')
  const { module } = parseSync(file, text)
  const dynamic = module.dynamicImports.flatMap((d) => {
    const m = /^(['"])(.*)\1$/.exec(text.slice(d.moduleRequest.start, d.moduleRequest.end))
    return m ? [m[2] as string] : []
  })
  return [
    ...module.staticImports.map((i) => i.moduleRequest.value),
    ...module.staticExports.flatMap((e) =>
      e.entries.flatMap((x) => (x.moduleRequest ? [x.moduleRequest.value] : [])),
    ),
    ...dynamic,
  ]
}

const sources = readdirSync(SRC, { recursive: true })
  .map(String)
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => join(SRC, f))

test('every folder of src/ is an area, and every area is a folder', () => {
  const dirs = readdirSync(SRC).flatMap((d) =>
    d === 'adapters' || d === 'targets'
      ? readdirSync(join(SRC, d)).map((s) => `${d}/${s}`)
      : statSync(join(SRC, d)).isDirectory()
        ? [d]
        : [],
  )
  expect(dirs.sort()).toEqual(Object.keys(AREAS).sort())
  for (const [area, entries] of Object.entries(AREAS) as [Area, Record<string, string>][]) {
    if (!UNIMPORTED.includes(area)) expect(existsSync(join(SRC, area, 'index.ts'))).toBe(true)
    for (const file of Object.values(entries)) expect(existsSync(join(SRC, area, file))).toBe(true)
  }
})

test('an area imports another only through #<area> or its entries, never its files', () => {
  const wrong: string[] = []
  for (const file of sources) {
    const own = areaOf(file)
    const at = relative(PKG, file)
    if (!own) {
      wrong.push(`${at}: outside every area`)
      continue
    }
    for (const spec of specifiers(file)) {
      if (spec.startsWith('.')) {
        const target = resolve(dirname(file), spec)
        // The package's own manifest (its version) is not another area.
        if (target === join(PKG, 'package.json')) continue
        if (areaOf(target) !== own)
          wrong.push(`${at}: ${spec} leaves ${own}; import its #area instead`)
        continue
      }
      if (spec.startsWith('@fyrqo/')) wrong.push(`${at}: ${spec} is #${spec.slice(7)} now`)
      if (spec === 'fyrqo' || spec.startsWith('fyrqo/'))
        wrong.push(`${at}: ${spec} is the public name; inside the package use #<area>`)
      if (!spec.startsWith('#')) continue
      const name = spec.slice(1)
      const area = AREA_NAMES.find((a) => name === a || name.startsWith(`${a}/`))
      if (!area) {
        wrong.push(`${at}: ${spec} names no area`)
        continue
      }
      if (own === 'openapi' && (area === 'dom' || area === 'compiler' || area === 'store'))
        wrong.push(`${at}: the API cannot depend on page code (${spec})`)
      if (area === own) wrong.push(`${at}: ${spec} is its own area; use a relative import`)
      if (UNIMPORTED.includes(area)) wrong.push(`${at}: ${spec}: no area imports ${area}`)
      const entry = name.slice(area.length + 1)
      if (entry && !(entry in AREAS[area]))
        wrong.push(
          `${at}: ${spec} is a file of ${area}, not one of its entries (${Object.keys(AREAS[area]).join(', ') || 'index only'})`,
        )
    }
  }
  expect(wrong).toEqual([])
})

test("the package's imports map is the one the areas give (bun run gen)", () => {
  const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as { imports: unknown }
  expect(pkg.imports).toEqual(importsMap())
})
