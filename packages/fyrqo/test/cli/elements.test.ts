import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { eventDetail } from '../../src/cli/element-detail.ts'
import { writeElementTypes } from '../../src/cli/element-types.ts'
import { elementDefinitions } from '../../src/cli/elements.ts'
import { LoadingReport } from '../../src/cli/loading-report.ts'
import { buildApp, linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)
const repoTsc = join(import.meta.dir, '../../../../node_modules/typescript/bin/tsc')

test('element modules are reachable only through matching pages and never evaluated by the server', async () => {
  const root = create({
    'fyrqo.config.ts': `export default {elements: {'x-card': () => import('./card.ts'), 'x-list': {load: './list.ts', when:'idle'}}}`,
    'card.ts': "customElements.define('x-card',class extends HTMLElement{})",
    'list.ts': "customElements.define('x-list',class extends HTMLElement{})",
    'src/routes/+page.tsx': 'export default function Home(){return <x-card>Visible</x-card>}',
    'src/routes/more/+page.tsx': 'export default function More(){return <x-card/>}',
    'src/routes/other/+page.tsx': 'export default function Other(){return <x-list/>}',
    'src/routes/plain/+page.tsx': 'export default function Plain(){return <p>Page</p>}',
  })
  const result = await buildApp(root)
  const app: { handler: (r: Request) => Promise<Response> } = await import(result.serverEntry)
  const html = async (path: string) =>
    (await app.handler(new Request(`https://example.org${path}`))).text()
  const home = await html('/')
  expect(home).toContain('<x-card>Visible</x-card>')
  expect(home).toContain('data-e="Elements"')
  const src = (body: string) => body.match(/<fyrqo-island data-c="([^"]+)"/)?.[1] ?? ''
  expect(src(home)).toBeTruthy()
  expect(src(await html('/more'))).toBe(src(home))
  expect(src(await html('/other'))).not.toBe(src(home))
  expect(await html('/plain')).not.toContain('<fyrqo-island')
  const script = readFileSync(join(root, 'dist/client', src(home)), 'utf8')
  expect(script).toContain('x-card')
  expect(script).not.toContain('x-list')
})

test('a page drawn without a route has the elements of its layouts and its own', async () => {
  const root = create({
    'fyrqo.config.ts': `export default {elements:{'x-menu':'./menu.ts','x-one':'./one.ts','x-far':'./far.ts'}}`,
    'menu.ts': "customElements.define('x-menu',class extends HTMLElement{})",
    'one.ts': "customElements.define('x-one',class extends HTMLElement{})",
    'far.ts': "customElements.define('x-far',class extends HTMLElement{})",
    'src/routes/+layout.tsx': 'export default (props) => <><x-menu/>{props.children}</>',
    'src/routes/+404.tsx': 'export default () => <x-one>Not here</x-one>',
    'src/routes/+page.tsx': 'export default () => <p>Home</p>',
    'src/routes/far/+page.tsx': 'export default () => <x-far/>',
  })
  const { serverEntry } = await buildApp(root)
  const app: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
  const page = await app.handler(
    new Request('https://example.org/nowhere', { headers: { accept: 'text/html' } }),
  )
  const html = await page.text()
  expect([page.status, html.includes('<x-one>Not here</x-one>')]).toEqual([404, true])
  const src = /<fyrqo-island data-c="([^"]+)" data-e="Elements"/.exec(html)?.[1] ?? 'no loader'
  const script = readFileSync(join(root, 'dist/client', src), 'utf8')
  expect(['x-menu', 'x-one', 'x-far'].map((tag) => script.includes(tag))).toEqual([
    true,
    true,
    false,
  ])
})

test('element config rejects invalid tags and computed loaders before bundling', () => {
  expect(() => elementDefinitions({ button: 'ui' })).toThrow('custom element name')
  expect(() => elementDefinitions({ 'x-card': async () => undefined })).toThrow('package')
  for (const path of [
    'https://example.org/ui',
    'ui"module',
    'ui\\widget',
    'ui\u0001',
    '//example.org/widget',
  ])
    expect(() => elementDefinitions({ 'x-card': path })).toThrow('package')
  expect(elementDefinitions({ 'x-card': '@design/ui/card' })['x-card']?.from).toBe(
    '@design/ui/card',
  )
})

test('generate manifest attributes and event detail without copying arbitrary type expressions', async () => {
  const declaration = {
    tagName: 'x-button',
    attributes: [
      { name: 'mode', type: { text: "'quiet' | 'loud'" } },
      { name: 'bad', type: { text: 'string; injected: never' } },
    ],
    events: [
      { name: 'change-mode', type: { text: 'CustomEvent<{next: number; source: Widget}>' } },
    ],
  }
  const root = create({
    'fyrqo.config.ts': "export default {elements:{'x-button':'widgets/button'}}",
    'src/routes/+page.tsx': 'export default function Page(){return <x-button/>}',
    'node_modules/widgets/package.json': JSON.stringify({
      name: 'widgets',
      exports: { './button': './button.js' },
      customElements: 'elements.json',
    }),
    'node_modules/widgets/button.js':
      "customElements.define('x-button',class extends HTMLElement{})",
    'node_modules/widgets/elements.json': JSON.stringify({
      modules: [{ declarations: [declaration] }],
    }),
  })
  await buildApp(root)
  const types = readFileSync(join(root, '.fyrqo/types/elements.d.ts'), 'utf8')
  expect(types).toContain(`"mode"?: Value<'quiet' | 'loud'>`)
  expect(types).toContain('"on:change-mode"?: Handler<{ "next": number; "source": any }>')
  expect(types).not.toContain('injected')
})

test('types the elements of every package an app lists, and refuses what they do not take', async () => {
  const manifest = {
    modules: [
      {
        declarations: [
          {
            tagName: 'ui-badge',
            attributes: [
              { name: 'tone', type: { text: "'success' | 'danger'" } },
              { name: 'size', type: { text: 'number' } },
              { name: 'dot', type: { text: 'boolean' } },
              { name: 'items', type: { text: 'Item[]' } },
              { name: 'steps', type: { text: 'number[]' } },
              { name: 'label', type: { text: 'string' } },
              { name: 'nothing', type: { text: 'undefined' } },
            ],
            events: [
              { name: 'ui-pick', type: { text: 'CustomEvent<{ value: string; item: Item }>' } },
              {
                name: 'ui-move',
                type: {
                  text: 'CustomEvent<Move>',
                  references: [{ name: 'Move', package: 'ui', start: 12, end: 16 }],
                },
              },
              {
                name: 'ui-far',
                type: {
                  text: 'CustomEvent<{ far: Far }>',
                  references: [{ name: 'Far', package: 'not-installed', start: 19, end: 22 }],
                },
              },
            ],
          },
        ],
      },
    ],
  }
  const page = (body: string) => `import 'ui/badge'
    interface Item { name: string }
    const items: Item[] = []
    export default function Page() { return <>${body}</> }`
  const root = linkFyrqo(
    create({
      'package.json': JSON.stringify({ dependencies: { ui: '1', broken: '1', absent: '1' } }),
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          exactOptionalPropertyTypes: true,
          skipLibCheck: true,
          jsx: 'react-jsx',
          jsxImportSource: 'fyrqo',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          target: 'ES2022',
          types: [],
        },
        include: ['src', '.fyrqo/types/elements.d.ts'],
      }),
      'node_modules/ui/package.json': JSON.stringify({
        name: 'ui',
        exports: { '.': { types: './index.d.ts' }, './badge': './badge.js' },
        customElements: './custom-elements.json',
      }),
      'node_modules/ui/index.d.ts':
        'export interface Move { from: string; to: { column: string; index: number } }',
      'node_modules/ui/badge.js': '',
      'node_modules/ui/badge.d.ts': 'export {}',
      'node_modules/ui/custom-elements.json': JSON.stringify(manifest),
      'node_modules/broken/package.json': JSON.stringify({ customElements: './elements.json' }),
      'node_modules/broken/elements.json': '{',
      'src/routes/+page.tsx': page(`<ui-badge tone="success" size={2} dot items={items}>A</ui-badge>
        <ui-badge tone={() => 'danger'} size="2" dot={undefined} title="t">B</ui-badge>
        <ui-badge steps={[1, 2]} label={3}>D</ui-badge><ui-badge steps="[1, 2]" label="three">E</ui-badge>
        <ui-badge on:ui-pick={(event: CustomEvent<{ item: Item }>) => { event.detail.item.name }}>C</ui-badge>
        <ui-badge on:ui-move={(event) => { const at: number = event.detail.to.index; return at }}>F</ui-badge>
        <ui-badge on:ui-far={(event) => event.detail.far.whatever}>G</ui-badge>`),
      'src/routes/wrong/+page.tsx': page(`<ui-badge tone="succes">A</ui-badge>
        <ui-badge size={[2]}>B</ui-badge>`),
    }),
  )
  writeElementTypes(await loadConfig(root, 'production'))
  const tsc = Bun.spawn([process.execPath, repoTsc, '--noEmit'], { cwd: root, stdout: 'pipe' })
  const said = await new Response(tsc.stdout).text()
  const found = said.matchAll(/^(\S+?)\(.*?error TS\d+: Type '(.+?)' is not/gm)
  expect(
    [...found].map((m) => `${m[1]} ${m[2]}`),
    said,
  ).toEqual(['src/routes/wrong/+page.tsx "succes"', 'src/routes/wrong/+page.tsx number[]'])
}, 30_000)

test('the detail of an event: every form of the grammar, names by their packages, and no other text', () => {
  const said = (text: string, references: unknown[] = []) =>
    eventDetail({ text, references }, (name) => name === 'ui')
  const move = { name: 'Move', package: 'ui', start: 12, end: 16 }
  expect(said('CustomEvent<Move>', [move])).toBe('import("ui").Move')
  expect(said('CustomEvent<Move>')).toBe('unknown')
  expect(
    said("CustomEvent<{ a: string, b?: 'x, y' | 'z; w'; c: { d: number[]; e: [1, -2] | null } }>"),
  ).toBe('unknown')
  expect(
    said("CustomEvent<{ a: string, b?: 'x, y' | 'z; w'; c: { d: number[]; e: [1, 2] | null } }>"),
  ).toBe('{ "a": string; "b"?: "x, y" | "z; w"; "c": { "d": number[]; "e": [1, 2] | null } }')
  const file = { name: 'File', package: 'global:', start: 20, end: 24 }
  const option = { name: 'Option', package: '@x/not-here' }
  expect(
    said('CustomEvent<{ file: File; all: (Option & { g?: string })[] }>', [file, option]),
  ).toBe('{ "file": File; "all": (any & { "g"?: string })[] }')
  expect(said('CustomEvent<{ by: Record<string, Move> }>', [{ ...move, start: 33 }])).toBe(
    '{ "by": Record<string, import("ui").Move> }',
  )
  for (const text of [
    'CustomEvent<string>; declare global { interface Window { x: 1 } }',
    'CustomEvent<typeof import("fs")>',
    'CustomEvent<`${string}`>',
    'CustomEvent<{ [key: string]: number }>',
    'CustomEvent<string> // more',
    'CustomEvent<',
    'Event',
    '',
  ])
    expect(said(text)).toBe('unknown')
  // A package name is written into a file that TypeScript reads.
  expect(said('CustomEvent<Move>', [{ ...move, package: 'ui").x; type A = ("' }])).toBe('unknown')
  expect(eventDetail(undefined, () => true)).toBe('unknown')
})

test('route registrations exclude comments and unrelated boundaries, and identify eager owners', async () => {
  const root = create({
    'fyrqo.config.ts': `export default {elements:{'x-meter':'./src/meter.ts'}}`,
    'src/meter.ts': `if(typeof customElements!=='undefined' && !customElements.get('x-meter'))customElements.define('x-meter',class extends HTMLElement{})`,
    'src/widgets.ts': `import './meter.ts'`,
    'src/Panel.tsx': `import './widgets.ts'
      export function Panel(){return <button onClick={()=>{}}>{[1].map(()=> <x-meter/>)}</button>}`,
    'src/routes/+page.tsx': `export default function Plain(){return <p>Page{/* <x-meter/> */}</p>}`,
    'src/routes/details/+page.tsx': `import {Panel} from '../../Panel.tsx'
    export default function Details(){return <Panel/>}`,
    'src/routes/details/+error.tsx': `export default function ErrorPage(){return <x-meter/>}`,
    'src/routes/only/+page.tsx': `export default function Only(){return <x-meter/>}`,
  })
  const config = await loadConfig(root, 'production')
  const loading = new LoadingReport()
  const warnings: string[] = []
  const warn = console.warn
  try {
    console.warn = (value) => warnings.push(String(value))
    const result = await build(config, { env: {}, loading })
    const app: { handler: (r: Request) => Promise<Response> } = await import(result.serverEntry)
    const html = await (await app.handler(new Request('https://example.org/'))).text()
    expect(html).not.toContain('data-e="Elements"')
  } finally {
    console.warn = warn
  }
  expect(loading.elements.has('/')).toBe(false)
  const report = loading.elements.get('/details')
  expect(report?.tags).toEqual([{ tag: 'x-meter', when: 'visible', owner: 'src/widgets.ts' }])
  expect(loading.elements.get('/only')?.tags).toEqual([{ tag: 'x-meter', when: 'visible' }])
  expect(report?.bootstrapBrotli).toBeGreaterThan(0)
  expect(report?.dynamicBrotli).toBeGreaterThan(0)
  expect(warnings.filter((line) => line.includes('<x-meter>'))).toHaveLength(1)
})
