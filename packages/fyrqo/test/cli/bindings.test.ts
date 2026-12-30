/** `bindings` of the config (RFC 0051): what may be named, the types, and what a package says of its Duoryn form. */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  bindingsEntry,
  bindingTypes,
  refuseTwice,
  resolveBindings,
} from '../../src/cli/bindings.ts'
import { DuoError, type DuoOutput } from '../../src/cli/duo-compiler.ts'
import { boundCalls, type NativeFile, nativeOf, nativesOf } from '../../src/cli/duo-natives.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const app = create({
  'src/db.ts': 'export const DB = {}\n',
  'node_modules/shelf/package.json': JSON.stringify({
    name: 'shelf',
    fyrqo: {
      native: { duoryn: './native/shelf.duo', exports: ['DB', 2], parts: ['of'], asks: ['of.get'] },
    },
  }),
  'node_modules/plain/package.json': '{"name":"plain"}',
  'node_modules/half/package.json': '{"name":"half","fyrqo":{"native":{"exports":["DB"]}}}',
})

test('a file of the app becomes absolute, and a package stays as it is written', () => {
  expect(resolveBindings(app, { DB: './src/db.ts', KV: '@scope/kv/node' })).toEqual({
    DB: join(app, 'src/db.ts'),
    KV: '@scope/kv/node',
  })
  expect(resolveBindings(app, undefined)).toEqual({})
})

test('a name that no module can export is refused', () => {
  expect(() => resolveBindings(app, { 'my-db': 'shelf' })).toThrow('"my-db" can\'t name a binding')
})

test('a file that is not there stops the build', () => {
  const missing = resolveBindings(app, { DB: './src/none.ts' })
  expect(() => bindingsEntry(missing, join(app, 'gen'))).toThrow('there is no file')
})

test('a name is the one of a Worker or of the config, and not both', () => {
  expect(() => refuseTwice({ DB: 'shelf' }, { DB: 'd1' })).toThrow('`DB`')
  expect(() => refuseTwice({ DB: 'shelf' }, { KV: 'kv' })).not.toThrow()
  expect(() => refuseTwice({ DB: 'shelf' }, undefined)).not.toThrow()
})

test('`ctx.platform.env.DB` has the type of the export', () => {
  const text = bindingTypes(join(app, '.fyrqo/types'), {
    DB: join(app, 'src/db.ts'),
    KV: 'shelf',
  })
  expect(text).toContain('DB: typeof import("../../src/db.ts")["DB"]')
  expect(text).toContain('KV: typeof import("shelf")["KV"]')
})

test('what a package says of its form, and nothing for one that says too little', () => {
  expect(nativeOf(join(app, 'src'), 'shelf')).toEqual({
    name: 'shelf',
    file: join(app, 'node_modules/shelf/native/shelf.duo'),
    exports: new Set(['DB']),
    parts: new Set(['of']),
    asks: new Set(['of.get']),
    calls: undefined,
  })
  for (const name of ['plain', 'half', 'missing']) expect(nativeOf(app, name)).toBeUndefined()
})

const output = (functions: DuoOutput['functions']): DuoOutput => ({
  name: 'shelf',
  js: '',
  wasm: '',
  types: '',
  functions,
  shapes: [],
  sources: [],
})
const CALL: DuoOutput['functions'][number] = {
  name: 'call',
  parameters: ['path', 'given'],
  takes: ['Text', 'Text'],
  result: 'Result<Text>',
  gives: 'result',
  needs: ['files'],
}
const config = { ...({} as Parameters<typeof nativesOf>[0]), root: app, bindings: {} }

test('a form that compiles is called by a function of the program', async () => {
  const used: NativeFile[] = []
  const natives = await nativesOf(
    config,
    () => {},
    (files) => used.push(...files),
    async () => output([CALL]),
  ).open(['shelf', 'plain', 'shelf/more'])
  expect([...natives.calls]).toEqual([['shelf', 'bound_0']])
  expect(natives.taken('shelf', 'DB')?.to).toBe('shelf')
  expect(natives.taken('shelf', 'other')).toBeUndefined()
  expect(natives.taken('shelf/more', 'DB')).toBeUndefined()
  expect(boundCalls(used, 3).join('')).toContain('uses files')
  expect(boundCalls(used, 3).join('')).toContain('m3.call(path, given)')
})

test('one that does not is left to the JavaScript, and the build says why', async () => {
  const of = async (compile: () => Promise<DuoOutput>) => {
    const said: string[] = []
    const natives = await nativesOf(config, (line) => said.push(line), undefined, compile).open([
      'shelf',
    ])
    expect(natives.taken('shelf', 'DB')).toBeUndefined()
    return said.join()
  }
  expect(await of(() => Promise.reject(new DuoError('needs Duoryn 9')))).toContain('needs Duoryn 9')
  expect(await of(async () => output([{ ...CALL, takes: ['Text'] }]))).toContain('fn call(')
  const other = of(() => Promise.reject(new Error('the disk is full')))
  await expect(other).rejects.toThrow('the disk is full')
})
