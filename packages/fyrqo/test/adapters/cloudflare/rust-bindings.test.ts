import { expect, test } from 'bun:test'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAppConfig } from '../../../src/adapters/cloudflare/config.ts'
import {
  bindingsRs,
  collectBindings,
  dotenvKeys,
  methodName,
  writeRustBindings,
} from '../../../src/adapters/cloudflare/rust-bindings.ts'

const fixtures = join(import.meta.dir, 'fixtures')

test('bindings.rs and bindings.json for every binding kind (snapshot)', () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-rs-'))
  cpSync(join(fixtures, 'all-bindings.jsonc'), join(root, 'wrangler.jsonc'))
  writeFileSync(join(root, '.dev.vars'), 'SESSION_SECRET=dev\nexport TOKEN="x"\n# NOT_ME=1\n')
  const app = readAppConfig(root, {})
  if (!app) throw new Error('no config')
  writeRustBindings(join(root, '.fyrqo'), app, [join(root, '.dev.vars')], 'wrangler.jsonc')
  expect(readFileSync(join(root, '.fyrqo', 'rust', 'bindings.rs'), 'utf8')).toMatchSnapshot()
  expect(
    JSON.parse(readFileSync(join(root, '.fyrqo', 'cloudflare', 'bindings.json'), 'utf8')),
  ).toMatchSnapshot()
})

test('method names: snake case, keywords escaped, clashes refused', () => {
  expect(methodName('API_KEY')).toBe('api_key')
  expect(methodName('myKv')).toBe('my_kv')
  expect(methodName('TYPE')).toBe('r#type')
  expect(methodName('SELF')).toBe('self_')
  expect(methodName('2FA')).toBe('b_2fa')
  expect(() =>
    bindingsRs(
      collectBindings({ kv_namespaces: [{ binding: 'MY_KV' }, { binding: 'myKv' }] }),
      'wrangler.jsonc',
    ),
  ).toThrow('bindings "MY_KV" and "myKv" both become bindings.rs method my_kv()')
  expect(dotenvKeys('A=1\n  export B = 2\n#C=3\nnot a line')).toEqual(['A', 'B'])
})
