import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ClientManifest } from '#spec'
import { loadConfig } from '../../src/cli/config.ts'
import { i18nCommand } from '../../src/cli/i18n/command.ts'
import { prerenderPages } from '../../src/cli/prerender.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('island dictionaries follow published pages even when a manifest label is shared', async () => {
  const root = create({
    'fyrqo.config.ts': `export default {i18n:{
      source:'en',locales:['en','es','fr'], routing:'prefix',
      pages:{'/private':{locales:['en']},'/help':{locales:['en','es']},'/group':{locales:['en','fr']}},
      manifests:['./components.json']
    }}`,
    'components.json': JSON.stringify({
      modules: [
        {
          declarations: [
            { tagName: 'x-search', attributes: [{ name: 'results-group', translatable: true }] },
          ],
        },
      ],
    }),
    'src/routes/+page.tsx':
      'export default function Index(){return <nav aria-label="Sections">Home</nav>}',
    'src/routes/private/+page.tsx': `import {Search} from '../../Search.tsx'
      export default function Private(){return <Search/>}`,
    'src/Search.tsx': `export function Search(){return <x-search results-group="Sections" onClick={()=>{}}/>}`,
    'src/routes/help/+page.tsx': `import {Help} from '../../Help.tsx'
      import {Shared} from '../../Shared.tsx'
      export default function Page(){return <><Help/><Shared/></>}`,
    'src/routes/group/+page.tsx': `import {Shared} from '../../Shared.tsx'
      export default function Page(){return <Shared/>}`,
    'src/Help.tsx': `export function Help(){return <button onClick={()=>{}}>Sections</button>}`,
    'src/Shared.tsx': `export function Shared(){return <button onClick={()=>{}}>Open</button>}`,
    'src/locales/es.po': 'msgid "Sections"\nmsgstr "Secciones"\n\nmsgid "Open"\nmsgstr "Abrir"\n',
    'src/locales/fr.po': 'msgid "Sections"\nmsgstr "Rubriques"\n\nmsgid "Open"\nmsgstr "Ouvrir"\n',
  })
  const result = await buildApp(root)
  const manifest: ClientManifest = JSON.parse(
    readFileSync(join(root, 'dist/server/manifest.json'), 'utf8'),
  )
  const chunks = manifest.i18n ?? {}
  expect(chunks['src/Search.tsx']).toBeUndefined()
  expect(Object.keys(chunks['src/Help.tsx'] ?? {})).toEqual(['es'])
  expect(Object.keys(chunks['src/Shared.tsx'] ?? {}).sort()).toEqual(['es', 'fr'])
  const files = readdirSync(result.clientDir, { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.js') && file.includes('i18n'),
  )
  expect(files).toHaveLength(3)
  const app: { handler: (request: Request) => Promise<Response> } = await import(result.serverEntry)
  const html = await (await app.handler(new Request('https://example.org/fr'))).text()
  expect(html).toContain('aria-label="Rubriques"')
})

test('the guide renders translated array data in prerendered HTML and island props', async () => {
  const guide = readFileSync(join(import.meta.dir, '../../../../docs/guide/i18n.md'), 'utf8')
  const example = guide.split('### Render array fields')[1]?.split('### Directives')[0] ?? ''
  const source = Object.fromEntries(
    [...example.matchAll(/```tsx? title="([^"]+)"\n([\s\S]*?)```/g)].map(([, file, code]) => [
      file,
      code,
    ]),
  )
  expect(Object.keys(source)).toHaveLength(3)
  const root = create({
    ...source,
    'fyrqo.config.ts': `export default {i18n:{source:'en',locales:['en','fr'],routing:'prefix',
      content:[{include:'src/cards/*.json',fields:['items.*.title'],routes:['/catalog']}]}}`,
    'src/cards/list.json': '{"items":[{"id":"a","title":"First steps"}]}',
    'src/locales/fr.po': 'msgid "First steps"\nmsgstr "Premiers pas"\n',
  })
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(join(import.meta.dir, '../..'), join(root, 'node_modules/fyrqo'), 'dir')
  const config = await loadConfig(root, 'production')
  await i18nCommand(config, ['export', '--locale', 'fr'], (text) =>
    writeFileSync(join(root, 'fr.json'), text),
  )
  const { serverEntry, clientDir } = await buildApp(root)
  await prerenderPages(serverEntry, clientDir, () => {})
  const html = readFileSync(join(clientDir, 'fr/catalog.html'), 'utf8')
  expect(html).toContain('Premiers pas')
  expect(html).not.toContain('First steps')
  expect(html.match(/Premiers pas/g)).toHaveLength(2)
})
