import { afterAll, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { devApp } from '../../src/cli/dev.ts'
import { updatesPage } from '../../src/cli/dev-client.ts'
import { affectedPages } from '../../src/cli/dev-modules.ts'
import { compilePattern } from '../../src/router/match.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('an edit re-evaluates the affected graph and leaves the other routes alone', async () => {
  const root = create({
    'fyrqo.config.ts': 'export default {portable:false}',
    'src/routes/+page.tsx':
      'const id = crypto.randomUUID(); export default function Index(){return <p>{id}</p>}',
    'src/routes/lazy/+server.ts':
      'export async function GET(){return new Response("<p>"+(await import("../../lazy")).title+"</p>")}',
    'src/lazy.ts': 'export const title="deferred"',
    'src/routes/a/+page.tsx':
      'import {title} from "../../shared"; export default function A(){return <p>{title}</p>}',
    'src/routes/b/[id]/+page.tsx':
      'import {title} from "../../../shared"; export default function B(){return <p>{title}</p>}',
    'src/shared.ts': 'export const title="first"',
    'src/new.ts': 'export const title="second"',
  })
  const app = await devApp({ root, overrides: {} })
  const get = async (path: string) => {
    const response = await app.fetch(
      new Request(`http://localhost${path}`, { headers: { accept: 'text/html' } }),
      { upgrade: () => false, timeout: () => {} },
    )
    expect(response?.status).toBe(200)
    return (await response?.text())?.match(/<p>([^<]+)<\/p>/)?.[1]
  }
  const edit = (file: string, text: string) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no published update')), 4500)
      app.publish = (msg) => {
        clearTimeout(timer)
        resolve(msg)
      }
      writeFileSync(join(root, file), text)
    })
  try {
    expect(await get('/lazy')).toBe('deferred')
    const original = await get('/')
    expect(original).toBeTruthy()
    expect(await get('/a')).toBe('first')
    const change = await edit('src/shared.ts', 'export {title} from "./new"')
    expect(await get('/a')).toBe('second')
    expect(await get('/b/1')).toBe('second')
    expect(await get('/')).toBe(original)
    expect(change).toContain('"patterns"')
    await edit('src/new.ts', 'export const title="third"')
    expect(await get('/b/2')).toBe('third')
    expect(await get('/')).toBe(original)
    expect(await edit('src/shared.ts', 'export const title=')).toContain('"error"')
    expect(await edit('src/shared.ts', 'export const title="fixed"')).not.toContain('"patterns"')
    expect(await get('/a')).toBe('fixed')
    expect(await edit('src/lazy.ts', 'export const title="loaded"')).not.toContain('"patterns"')
    expect(await get('/lazy')).toBe('loaded')
  } finally {
    await app.stop()
  }
}, 25000)

test('shared layouts invalidate all descendants but hooks and unknown inputs refresh the whole app', () => {
  const sources = {
    routes: [
      { pattern: '/', files: ['home'] },
      { pattern: '/shop/[id]', files: ['shop', 'item'] },
      { pattern: '/shop', files: ['shop', 'index'] },
    ],
    everywhere: ['error'],
    root: [],
  }
  const graph = new Map([
    ['entry', ['home', 'item', 'shop', 'index', 'hooks', 'error']],
    ['item', []],
    ['shop', ['format']],
    ['format', ['shop']],
    ['hooks', []],
    ['error', []],
  ])
  const update = (...files: string[]) => affectedPages(graph, 'entry', sources, files)
  expect(update('format')?.some((p) => updatesPage(p, '/shop/12'))).toBe(true)
  expect(update('format')?.some((p) => updatesPage(p, '/shop'))).toBe(true)
  expect(update('format')?.some((p) => updatesPage(p, '/'))).toBe(false)
  for (const f of ['hooks', 'error', 'unknown']) expect(update('item', f)).toBeUndefined()
})

test('live updates match the router and treat punctuation in route names literally', () => {
  const paths = [
    '/',
    '/news',
    '/en/news/',
    '/fr',
    '/fr/news/1',
    '/docs',
    '/docs/a/b',
    '/v1.2',
    '/v1a2',
    '/a+b',
    '/(a+)+',
  ]
  for (const pattern of [
    '/',
    '/[name]',
    '/[[lang]]/news/[[page]]',
    '/docs/[...rest]',
    '/[...all]',
    '/v1.2',
    '/a+b',
    '/(a+)+',
  ]) {
    const { regex } = compilePattern(pattern)
    for (const path of paths) expect(updatesPage(pattern, path)).toBe(regex.test(path))
  }
})
