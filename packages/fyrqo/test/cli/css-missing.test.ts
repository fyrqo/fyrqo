import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildApp } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { classNames } from '../../src/cli/css-missing.ts'
import { projects } from './fixtures/app.ts'
import { devServer } from './fixtures/dev.ts'

const { create, remove } = projects()
afterAll(remove)

const STATIC = JSON.stringify(join(import.meta.dir, '../../src/adapters/static/index.ts'))
const SERVER = JSON.stringify(join(import.meta.dir, '../../src/cli/server.ts'))
const BOX = `export function Box() { return <p class="demo-box plain">Box</p> }\n`
const START = `import { defineService } from ${SERVER}\nexport default defineService({})\n`
/** A component whose stylesheet only the layout of another section imports. */
const files = (css: string, more = ''): Record<string, string> => ({
  'fyrqo.config.ts': `${more ? `import { staticAdapter } from ${STATIC}\n` : ''}export default { portable: false, css: ${css}${more} }\n`,
  'src/components/Box.tsx': BOX,
  'src/components/box.css': '.demo-box { padding: 40px; }\n.other .plain { color: red; }\n',
  'src/routes/+page.tsx': `import { Box } from '../components/Box.tsx'
export const prerender = true
export default function Page() { return <div><Box /><a href="/app">app</a></div> }
`,
  'src/routes/(app)/+layout.tsx': `import '../../components/box.css'
export default function Layout(props: { children: unknown }) { return <section>{props.children}</section> }
`,
  'src/routes/(app)/app/+page.tsx': `import { Box } from '../../../components/Box.tsx'
export const prerender = true
export default function Page() { return <div><Box /><a href="/">home</a></div> }
`,
})

/** What a build says of `css.split`. */
async function said(root: string, service?: string): Promise<string[]> {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await buildApp(await loadConfig(root, 'production', {}, service), {
      sbom: false,
      version: '1.0.0',
    })
    return warn.mock.calls
      .map((c) => String(c[0]).trim())
      .filter((m) => /css\.(split|missing)/.test(m))
  } finally {
    warn.mockRestore()
  }
}

const NOTE =
  '[fyrqo] css.split: / uses `.demo-box` (src/components/Box.tsx) without its rules: src/components/box.css is loaded on other routes only. Import it in src/components/Box.tsx.'

describe('css.missing', () => {
  for (const split of ['true', "'layout'"])
    test(`split ${split}: the build names the class, its stylesheet, the component and the page`, async () => {
      const root = create(files(`{ split: ${split} }`))
      expect(await said(root)).toEqual([NOTE])
      writeFileSync(join(root, 'src/components/Box.tsx'), `import './box.css'\n${BOX}`)
      expect(await said(root)).toEqual([])
    })

  test('one stylesheet for the app misses nothing', async () => {
    expect(await said(create(files('{}')))).toEqual([])
  })

  test('`error` stops the build and `false` says nothing', async () => {
    const root = create(files("{ split: true, missing: 'error' }"))
    await expect(said(root)).rejects.toThrow('.demo-box')
    expect(await said(create(files('{ split: true, missing: false }')))).toEqual([])
  })

  test('the pages of a static site are read too', async () => {
    expect(await said(create(files('{ split: true }', ', adapter: staticAdapter()')))).toEqual([
      NOTE,
    ])
  })

  test('a page with rules of its own for the class misses nothing', async () => {
    const root = create({
      ...files('{ split: true }'),
      'src/routes/home.css': '@media (width > 1px) { .home { & .demo-box { margin: 0; } } }\n',
    })
    const page = join(root, 'src/routes/+page.tsx')
    writeFileSync(page, `import './home.css'\n${await Bun.file(page).text()}`)
    expect(await said(root)).toEqual([])
  })

  /** The same files, served by two named apps. */
  const apart = (css: string, more: Record<string, string> = {}): Record<string, string> => ({
    ...files('{}'),
    'fyrqo.config.ts': `export default { portable: false, css: ${css}, services: {
      web: { entry: 'src/web.ts', routes: { exclude: ['/app'] } },
      dapp: { entry: 'src/dapp.ts', routes: { include: ['/app'] } },
    } }\n`,
    'src/web.ts': START,
    'src/dapp.ts': START,
    ...more,
  })
  const ELSEWHERE =
    '[fyrqo] css.missing: / uses `.demo-box` (src/components/Box.tsx) without its rules: src/components/box.css is loaded in the service dapp only. Import it in src/components/Box.tsx.'

  for (const css of ["{ split: 'layout' }", '{ split: true }', '{}'])
    test(`with ${css}: styles that only another service loads`, async () => {
      const root = create(apart(css))
      expect(await said(root, 'web')).toEqual([ELSEWHERE])
      expect(await said(root, 'dapp')).toEqual([])
      writeFileSync(join(root, 'src/components/Box.tsx'), `import './box.css'\n${BOX}`)
      for (const name of ['web', 'dapp']) expect(await said(root, name)).toEqual([])
    })

  test('`error` stops the build of a service, and `false` says nothing', async () => {
    await expect(said(create(apart("{ missing: 'error' }")), 'web')).rejects.toThrow(ELSEWHERE)
    expect(await said(create(apart('{ missing: false }')), 'web')).toEqual([])
  })

  test('a class of the same name in an app that does not show the component says nothing', async () => {
    const own = `export default function Page() { return <p class="demo-box">another</p> }\n`
    const root = create(apart('{}', { 'src/routes/(app)/app/+page.tsx': own }))
    expect(await said(root, 'web')).toEqual([])
  })

  test('a service that cannot be read is named, and the build goes on', async () => {
    const broken = "throw new Error('DAPP_KEY is not set')\n"
    const notes = await said(create(apart('{}', { 'src/dapp.ts': broken })), 'web')
    expect(notes[0]).toContain('the styles of the service dapp are not compared.')
    expect(notes[0]).toContain('DAPP_KEY is not set')
    // Its routes are then some that nobody serves.
    expect(notes[1]).toContain('box.css is loaded only on routes that this build leaves out.')
    expect(notes).toHaveLength(2)
  })

  test('styles of routes that no build of the config serves', async () => {
    const config =
      "export default { portable: false, backend: { routes: { exclude: ['/app'] } } }\n"
    expect(await said(create({ ...files('{}'), 'fyrqo.config.ts': config }))).toEqual([
      ELSEWHERE.replace('in the service dapp only', 'only on routes that this build leaves out'),
    ])
  })

  test('class names as an element has them', () => {
    // Put in: Bun 1.4 writes such letters as escapes in the text of `String.raw`.
    const size = 'größe'
    expect(
      classNames(
        String.raw`/* .no */ .a.b-c:hover, .md\:w-1\/2 > .${size} { width: .5rem; background: url(x.png); content: ".text" } .\31 0{} .content-\[\'\'\] .z{}`,
      ),
    ).toEqual(['a', 'b-c', 'md:w-1/2', size, '10', "content-['']", 'z'])
  })
})

describe('css.split in dev', () => {
  const styles = (html: string): string =>
    [...html.matchAll(/<style[^>]*>([^<]*)<\/style>/g)].map((m) => m[1]).join('\n')

  for (const split of ['true', "'layout'"])
    test(`split ${split}: a page has the stylesheets that the build gives it`, async () => {
      const root = create(files(`{ split: ${split} }`))
      const dev = await devServer(root)
      const css = async (path: string) => styles(await (await dev.get(path)).text())
      try {
        expect(await css('/')).not.toContain('.demo-box')
        expect(await css('/app')).toContain('padding: 40px')
        // The rules of one section change: its pages have them, without a build of the code.
        expect(
          await dev.edit('src/components/box.css', '.demo-box { padding: 41px; }\n'),
        ).toContain('"type":"css"')
        expect(await css('/app')).toContain('padding: 41px')
        expect(await css('/')).not.toContain('.demo-box')
        // The same files, on other pages: the import moves into the component.
        await dev.edit('src/components/Box.tsx', `import './box.css'\n${BOX}`)
        expect(await css('/')).toContain('padding: 41px')
        expect(await css('/app')).toContain('padding: 41px')
      } finally {
        await dev.stop()
      }
    })

  test('without split every page has the one stylesheet', async () => {
    const dev = await devServer(create(files('{}')))
    try {
      expect(await (await dev.get('/')).text()).toContain('padding: 40px')
    } finally {
      await dev.stop()
    }
  })
})
