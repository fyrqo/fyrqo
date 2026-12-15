import { describe, expect, test } from 'bun:test'
import * as d from '../../src/config/all-defaults.ts'
import {
  assertValid,
  entries,
  isPerStage,
  readEnv,
  resolveEnv,
  type Spec,
  validate,
} from '../../src/config/index.ts'

describe('resolveEnv', () => {
  test('plain values apply to every stage; per-stage objects pick the stage', () => {
    expect(resolveEnv(true, 'production')).toBe(true)
    const v = { dev: true, production: false }
    expect(resolveEnv(v, 'dev')).toBe(true)
    expect(resolveEnv(v, 'production')).toBe(false)
    expect(resolveEnv(v, 'preview')).toBeUndefined()
    expect(resolveEnv(v, 'preview', true)).toBe(true)
    expect(resolveEnv(undefined, 'dev', 'x')).toBe('x')
  })
  test('only objects made of stage keys count as per-stage', () => {
    expect(isPerStage({ dev: 1 })).toBe(true)
    expect(isPerStage({ dev: 1, other: 2 })).toBe(false)
    expect(isPerStage({})).toBe(false)
    expect(isPerStage([1])).toBe(false)
    expect(isPerStage(null)).toBe(false)
  })
  test('readEnv reads process env and survives a missing one', () => {
    process.env.FYRQO_TEST_VAR = 'yes'
    expect(readEnv('FYRQO_TEST_VAR')).toBe('yes')
    delete process.env.FYRQO_TEST_VAR
    expect(readEnv('FYRQO_TEST_VAR')).toBeUndefined()
  })
})

const spec: Spec = {
  type: 'object',
  keys: {
    port: { type: 'number' },
    name: { type: 'string' },
    on: { type: 'env', of: { type: 'boolean' } },
    mode: { type: 'enum', values: ['app', 'api'] },
    list: { type: 'array', of: { type: 'string' } },
    nav: {
      type: 'union',
      of: [
        { type: 'enum', values: ['document', 'client'] },
        { type: 'object', keys: { mode: { type: 'enum', values: ['client'] } } },
      ],
    },
    map: { type: 'record', of: { type: 'number' } },
    fn: { type: 'function' },
    any: { type: 'any' },
    nested: { type: 'object', keys: { deep: { type: 'number' } } },
    loose: { type: 'object', open: true, keys: {} },
  },
}

describe('validate', () => {
  test('accepts valid options, per-stage values and omitted keys', () => {
    expect(
      validate(
        {
          port: 1,
          name: 'a',
          on: { dev: true, production: false },
          mode: 'api',
          list: ['x'],
          nav: { mode: 'client' },
          map: { a: 1 },
          fn: () => 0,
          any: Symbol(),
          nested: { deep: 2 },
          loose: { whatever: 1 },
        },
        spec,
      ),
    ).toEqual([])
    expect(validate({ nav: 'client', on: true }, spec)).toEqual([])
  })
  test('reports each problem with its path', () => {
    const issues = validate(
      {
        port: '80',
        mode: 'web',
        list: ['a', 2],
        map: { a: 'x' },
        nested: { deep: NaN },
        on: { dev: 'yes' },
        fn: 1,
      },
      spec,
    )
    expect(issues.map((i) => i.path)).toEqual([
      'port',
      'mode',
      'list[1]',
      'map.a',
      'nested.deep',
      'on.dev',
      'fn',
    ])
    expect(issues[1]?.message).toBe('expected "app" | "api", got "web"')
  })
  test('unknown options fail, with a suggestion when one is close', () => {
    expect(validate({ prot: 1 }, spec)).toEqual([
      { path: 'prot', message: 'unknown option (did you mean "port"?)' },
    ])
    expect(validate({ zzzzzz: 1 }, spec)).toEqual([{ path: 'zzzzzz', message: 'unknown option' }])
    expect(validate({ nested: { deeep: 1 } }, spec)[0]?.path).toBe('nested.deeep')
  })
  test('unions report the object branch, or the whole union', () => {
    expect(validate({ nav: { mode: 'server' } }, spec)[0]?.path).toBe('nav.mode')
    expect(validate({ nav: 3 }, spec)[0]?.message).toContain('"document" | "client" | object')
    expect(validate({ list: 'x', map: [], nested: 1 }, spec).length).toBe(3)
  })
  test('assertValid throws one readable error', () => {
    expect(() => assertValid({ port: 'x', bad: 1 }, spec, 'fyrqo.config.ts')).toThrow(
      /Invalid fyrqo\.config\.ts:\n {2}- port: expected number, got "x"\n {2}- bad: unknown option/,
    )
    expect(() => assertValid({ port: 1 }, spec, 'x')).not.toThrow()
  })
  test('entries flattens the schema for generated docs', () => {
    const paths = entries(spec).map(([p]) => p)
    expect(paths).toContain('nested')
    expect(paths).toContain('nested.deep')
    expect(paths).toContain('port')
  })
})

test('defaults are plain values, all in one namespace', () => {
  expect(d.DEV_PORT).toBe(3977)
  expect(d.ASSETS_PREFIX.startsWith('/') && d.ASSETS_PREFIX.endsWith('/')).toBe(true)
  for (const v of Object.values(d))
    expect(['string', 'number', 'boolean', 'object']).toContain(typeof v)
})
