import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BunPlugin } from 'bun'
import { compile, fyrqoPlugin, routeFileId, slashedLinks } from '../../src/compiler/index.ts'

const ssr = (src: string, file = 'x.tsx') => compile(src, file, { mode: 'ssr', id: file })
const dom = (src: string, file = 'x.tsx') => compile(src, file, { mode: 'dom', id: file })

describe('href inlining', () => {
  test('calls with literal arguments become strings', () => {
    const src = `import { href } from 'fyrqo'
export const A = () => <a href={href('/blog/[slug]', { slug: 'a b' }, { search: { page: 2 }, hash: 'top' })}>x</a>
export const about = href('/about')`
    for (const out of [ssr(src).code, dom(src).code]) {
      expect(out).toContain('/blog/a%20b?page=2#top')
      expect(out).toContain(`export const about = "/about"`)
      expect(out).not.toContain('href(')
    }
  })

  test('a link stands in the code as every other text does: nothing in it ends a script', () => {
    const src = `import { href } from 'fyrqo'\nexport const a = href('/a</script>')`
    for (const out of [ssr(src).code, dom(src).code])
      expect(out).toContain(String.raw`export const a = "/a\u003c/script>"`)
  })

  test('href from fyrqo/router, the path `fyrqo migrate one-package` writes for @fyrqo/router', () => {
    for (const from of ['fyrqo/router', '@fyrqo/router']) {
      const src = `import { href } from '${from}'\nexport const about = href('/about')`
      expect(ssr(src).code).toContain(`export const about = "/about"`)
    }
  })

  test('dynamic arguments, missing params and other functions are left alone', () => {
    const src = `import { href as link } from 'fyrqo/navigation'
import { href } from './mine.ts'
export const A = (p: { s: string }) => <a href={link('/blog/[slug]', { slug: p.s })}>x</a>
export const b = link('/blog/[slug]')
export const c = href('/about')`
    const out = ssr(src).code
    expect(out).toContain("link('/blog/[slug]', { slug: p.s })")
    expect(out).toContain("link('/blog/[slug]')")
    expect(out).toContain("href('/about')")
  })

  test("the links of an app with `trailingSlash: 'always'` end with the slash", () => {
    const src = `import { href } from 'fyrqo'
export const a = href('/about')
export const b = href('/')
export const c = href('/docs/[...rest]', { rest: 'guide/file.txt' })
export const d = href('/blog/[slug]', { slug: 'a b' }, { search: { page: 2 }, hash: 'top' })
export const e = (slug: string) => href('/blog/[slug]', { slug: href('/x') + slug })
export const f = (own: [string]) => href(...own)`
    const linked = slashedLinks('x.tsx', src, 'always')
    const { code } = ssr(linked)
    for (const link of ['/about/', '/', '/docs/guide/file.txt', '/blog/a%20b/?page=2#top'])
      expect(code).toContain(`= "${link}"`)
    expect(code).toContain(`href('/blog/[slug]', { slug: "/x/" + slug }, {}, 'always')`)
    expect(code).toContain('href(...own)')
    for (const other of ['never', 'ignore', undefined] as const)
      expect(slashedLinks('x.tsx', src, other)).toBe(src)
  })

  test('a local binding that shadows the import is not the framework href', () => {
    const src = `import { href } from 'fyrqo'
import { href as link } from 'fyrqo'
const localize = (href: (p: string) => string) => href('/about')
function block() {
  {
    const href = (p: string) => \`/fr\${p}\`
    return href('/about')
  }
}
function hoisted() {
  if (true) {
    var href = (p: string) => \`/de\${p}\`
  }
  return href('/about')
}
const caught = () => {
  try {
    throw 0
  } catch (href) {
    return href('/about')
  }
}
const named = function href(p: string): string {
  return p ? href('') : '/x'
}
export const out = [localize((p) => \`/fr\${p}\`), block(), hoisted(), caught(), named('/a')]
export const plain = href('/about')
export const alias = link('/about')
export const inBlock = () => {
  {
    return href('/about')
  }
}`
    for (const out of [ssr(src).code, dom(src).code]) {
      // Each shadowed call is left as written.
      expect(out.match(/href\('\/about'\)/g)?.length).toBe(4)
      expect(out).toContain("href('')")
      expect(out).toContain('export const plain = "/about"')
      expect(out).toContain('export const alias = "/about"')
      expect(out).toMatch(/return "\/about"/)
    }
  })
})

describe('route id check', () => {
  test('route files know their id', () => {
    expect(routeFileId('/r', '/r/+page.tsx')).toEqual({ kind: 'page', id: '/' })
    expect(routeFileId('/r', '/r/(m)/blog/[slug]/+page.tsx')).toEqual({
      kind: 'page',
      id: '/blog/[slug]',
    })
    expect(routeFileId('/r', '/r/(m)/+layout.tsx')).toEqual({ kind: 'layout', id: '/(m)' })
    expect(routeFileId('/r', '/r/api/x/+server.ts')).toEqual({ kind: 'server', id: '/api/x' })
    expect(routeFileId('/r', '/r/lib/util.tsx')).toBeUndefined()
    expect(routeFileId('/r', '/other/+page.tsx')).toBeUndefined()
  })

  test("reports another route's id with a code frame", () => {
    const src = `import type { PageProps, RequestContext } from 'fyrqo'
export const loader = (ctx: RequestContext<'/blog/[slug]'>) => ctx.params
export default function P(props: PageProps<'/blog/[id]'>) { return <p>{props.url.href}</p> }`
    const r = compile(src, 'src/routes/blog/[slug]/+page.tsx', {
      mode: 'ssr',
      routeFile: { kind: 'page', id: '/blog/[slug]' },
    })
    expect(r.routeIdIssues).toHaveLength(1)
    const issue = r.routeIdIssues?.[0]
    expect(issue?.message).toBe(
      "PageProps<'/blog/[id]'> in a page file of route '/blog/[slug]': use PageProps<'/blog/[slug]'>",
    )
    expect(issue?.frame).toBe(
      `src/routes/blog/[slug]/+page.tsx:3:44\n  3 | export default function P(props: PageProps<'/blog/[id]'>) { return <p>{props.url.href}</p> }\n    |                                            ^`,
    )
    // Generic forms and the file's own id are fine.
    const ok = compile(
      `export default function P(props: PageProps<{ a: 1 }> & LayoutProps<'/x'>) { return <p /> }`,
      'p.tsx',
      { mode: 'ssr', routeFile: { kind: 'page', id: '/' } },
    )
    expect(ok.routeIdIssues).toBeUndefined()
  })
})

describe('route id check in the plugin', () => {
  const dir = join(import.meta.dir, '.routes-plugin')
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const write = (file: string, text: string): string => {
    const path = join(dir, 'routes', file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    return path
  }
  const plugin = (checkIds: 'error' | 'warn' | false) =>
    fyrqoPlugin({ mode: 'ssr', root: dir, routes: { dir: join(dir, 'routes'), checkIds } })
  const bundle = (entry: string, own: BunPlugin) =>
    Bun.build({
      entrypoints: [entry],
      external: ['@fyrqo/server/runtime', 'fyrqo'],
      throw: false,
      plugins: [own],
    })
  const build = (entry: string, checkIds: 'error' | 'warn' | false) =>
    bundle(entry, plugin(checkIds))

  test("fails the build with 'error', not with false; checks +server.ts too", async () => {
    const page = write(
      'about/+page.tsx',
      `import type { PageProps } from 'fyrqo'\nexport default (p: PageProps<'/abuot'>) => <p>{p.url.href}</p>\n`,
    )
    const failed = await build(page, 'error')
    expect(failed.success).toBe(false)
    expect(failed.logs.map((l) => l.message).join('\n')).toContain(
      "PageProps<'/abuot'> in a page file of route '/about'",
    )
    expect((await build(page, false)).success).toBe(true)
    const server = write(
      'api/+server.ts',
      `import type { RequestContext } from 'fyrqo'\nexport const GET = (c: RequestContext<'/apx'>) => new Response(c.url.href)\n`,
    )
    expect((await build(server, 'error')).success).toBe(false)
  })

  test("warns once in a build with 'warn', also when it bundles the server twice", async () => {
    const page = `import type { PageProps } from 'fyrqo'
export default (p: PageProps<'/x'>) => <p>{p.url.href}</p>
`
    const server = `import type { RequestContext } from 'fyrqo'
export const GET = (c: RequestContext<'/y'>) => new Response(c.url.href)
`
    const files = [write('warn/+page.tsx', page), write('warn/+server.ts', server)]
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const own = plugin('warn')
      for (const file of [...files, ...files]) expect((await bundle(file, own)).success).toBe(true)
      expect(warn.mock.calls.map(([text]) => String(text).split('\n')[1])).toEqual([
        expect.stringContaining('+page.tsx:2:'),
        expect.stringContaining('+server.ts:2:'),
      ])
    } finally {
      warn.mockRestore()
    }
  })
})
