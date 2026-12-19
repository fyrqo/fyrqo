import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { i18nCommand } from '../../src/cli/i18n/command.ts'
import { readCatalog } from '../../src/cli/i18n/index.ts'
import { LoadingReport } from '../../src/cli/loading-report.ts'

const dirs: string[] = []
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true })
})

async function project(format = 'po', extra = '') {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-publication-'))
  dirs.push(root)
  const write = (path: string, text: string) => writeFileSync(join(root, path), text)
  mkdirSync(join(root, 'src/routes/help'), { recursive: true })
  write('src/routes/+page.tsx', 'export default function Home(){return <p>Home page</p>}')
  write('src/routes/help/+page.tsx', 'export default function Help(){return <p>Help page</p>}')
  write(
    'fyrqo.config.ts',
    `export default {i18n:{source:'en', locales:['en','es','fr'], format:'${format}', ${extra}}}`,
  )
  const config = await loadConfig(root)
  const i18n = config.i18n
  if (!i18n) throw new Error('Missing locale options')
  const run = async (...args: string[]) => {
    const log: string[] = []
    await i18nCommand(config, args, (s) => log.push(s))
    return log.join('\n')
  }
  return { root, write, run, entries: (locale = 'es') => readCatalog(i18n, locale).entries }
}

for (const format of ['po', 'json'])
  test(`a ${format} extraction updates only selected pages and locales`, async () => {
    const { run, write, entries, root } = await project(format)
    const result = JSON.parse(await run('extract', '--route', '/help', '--locale', 'es', '--json'))
    expect(result).toMatchObject({
      version: 1,
      source: 2,
      selected: 1,
      targets: [{ required: 1, changed: true, locale: 'es' }],
    })
    expect(entries().map((e) => e.msgid)).toEqual(['Help page'])
    expect(existsSync(join(root, `src/locales/fr.${format}`))).toBe(false)
    await run('extract')
    write(
      'translations.json',
      JSON.stringify({ locale: 'es', messages: { 'Home page': 'Inicio' } }),
    )
    await run('import', '--locale', 'es', '--file', 'translations.json')
    const original = entries().find((e) => e.msgid === 'Home page')
    expect(original?.msgstr).toEqual(['Inicio'])
    write(
      'src/routes/help/+page.tsx',
      'export default function Help(){return <p>New help page</p>}',
    )
    const args = ['extract', '--route=/help', '--locale=es']
    await run(...args)
    expect(entries().find((e) => e.msgid === 'Home page')).toEqual(original)
    expect(entries().find((e) => e.msgid === 'Help page')?.obsolete).toBeFalsy()
    expect(entries().some((e) => e.msgid === 'New help page')).toBe(true)
    expect(entries('fr').some((e) => e.msgid === 'New help page')).toBe(false)
    expect(await run(...args)).toContain('unchanged')
    await expect(run('extract', '--route', '/unknown')).rejects.toThrow('No page')
    await expect(run('extract', '--locale', 'de')).rejects.toThrow('Unknown locale')
  })

test('explicit page scopes on shared data constrain extraction and the coverage report', async () => {
  const { run, write, entries } = await project(
    'po',
    `pages:{'/help':{locales:['en','es']}},content:[{include:'copy.json',fields:['headline','title'],routes:['/help'],
    extract:()=>[{field:'headline',text:'Intro',line:1,routes:['/']},{field:'title',text:'First steps',line:2}]}]`,
  )
  write('copy.json', '{}')
  await run('extract')
  expect(
    entries('fr')
      .map((e) => e.msgid)
      .sort(),
  ).toEqual(['Home page', 'Intro'])
  const help = await run('status', '--route', '/help', '--locale', 'es', '--json')
  expect(help).toContain('First steps')
  expect(help).not.toContain('Intro')
  expect(JSON.parse(help).locales[0].extracted).toBe(2)
  expect(
    JSON.parse(await run('status', '--route', '/help', '--locale', 'fr', '--json')).locales,
  ).toEqual([])
})

test('protected tokens can move but cannot be removed, replaced or duplicated', async () => {
  const { run, write, entries, root } = await project(
    'po',
    String.raw`protect:text=>text.match(/\d+%|USD|%\w+%/g)??[]`,
  )
  const id = 'Save 20% in USD for %user%'
  write('src/routes/help/+page.tsx', `export default function Help(){return <p>${id}</p>}`)
  await run('extract')
  const draft = (text: string) => {
    write('input.json', JSON.stringify({ locale: 'es', messages: { [id]: text } }))
    return run('import', '--locale', 'es', '--file', 'input.json')
  }
  for (const bad of ['25% USD %user%', '20% EUR %user%', '20% USD', '20% USD USD %user%']) {
    await expect(draft(bad)).rejects.toThrow('protected tokens')
  }
  await draft('%user% ahorra 20% en USD')
  expect(entries().find((e) => e.msgid === id)?.msgstr).toEqual(['%user% ahorra 20% en USD'])
  const path = 'src/locales/es.po'
  write(path, readFileSync(join(root, path), 'utf8').replace('ahorra 20%', 'ahorra 45%'))
  await expect(run('check', '--min', '0', '--locale', 'es')).rejects.toThrow('broken')
})

test('report distinguishes generated catalogs from browser JavaScript map policy', async () => {
  const { root } = await project()
  const report = new LoadingReport()
  report.catalog('/lang.js', 'export default []', 'es')
  for (const setting of [true, 'hidden', false] as const) {
    report.write(root, setting)
    const data = JSON.parse(readFileSync(join(root, 'loading.json'), 'utf8'))
    expect(data.mapPolicy).toEqual({
      catalog: 'generated',
      javascript: setting === true ? 'linked' : setting === false ? 'disabled' : 'hidden',
    })
    expect(data.chunks[0].kind).toBe('catalog')
  }
})
