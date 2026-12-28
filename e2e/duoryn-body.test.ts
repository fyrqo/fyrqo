/**
 * The fast way to the body of an endpoint in Duoryn (`validator-duoryn-sure.ts`) against the long one, which
 * `duoryn-server.test.ts` compares with JavaScript: what the fast way takes, the long way takes with the same value.
 * Skipped without the compiler (`FYRQO_DUORYN`).
 */
import { afterAll, expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checksOf } from '../packages/fyrqo/src/cli/validator-code.ts'
import { duorynCheck } from '../packages/fyrqo/src/cli/validator-duoryn.ts'
import { SureChecks } from '../packages/fyrqo/src/cli/validator-duoryn-sure.ts'
import type { CheckNode } from '../packages/fyrqo/src/cli/validator-nodes.ts'
import { duorynServer } from '../packages/fyrqo/src/compiler/duoryn/module.ts'
import { ENDPOINT_NEEDS } from '../packages/fyrqo/src/compiler/duoryn/print.ts'
import { validate } from '../packages/fyrqo/src/openapi/validate.ts'
import { randomOf } from '../packages/fyrqo/test/compiler/duoryn-random.ts'
import { COMPILER } from '../packages/fyrqo/test/compiler/duoryn-run.ts'
import { HALVES, STRANGE_BODIES } from './fixtures/duoryn-bodies.ts'

const root = resolve(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'fyrqo-duo-body-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

type Schema = Record<string, unknown>
const text = { type: 'string' }
const whole = { type: 'integer' }
const object = (properties: Schema, required = Object.keys(properties)): Schema => ({
  type: 'object',
  properties,
  required,
})

/** Bodies with their type in TypeScript, and whether there is a fast way to them. */
const BODIES: { schema: Schema; type: string; fast: boolean }[] = [
  {
    schema: object({
      customer: { ...text, minLength: 1 },
      lines: {
        type: 'array',
        maxItems: 4,
        items: object({ sku: text, count: { ...whole, minimum: 1 }, price: { type: 'number' } }),
      },
    }),
    type: '{ customer: string; lines: { sku: string; count: number; price: number }[] }',
    fast: true,
  },
  {
    schema: object(
      {
        a: { ...text, minLength: 2, maxLength: 4 },
        b: { type: 'number', exclusiveMinimum: 0, maximum: 1e21 },
        c: { type: 'boolean' },
        d: object({ e: { ...text, enum: ['x', 'é"\\'] }, f: { ...whole, default: 7 } }, ['e']),
        g: object({ h: whole }, []),
      },
      ['a', 'd'],
    ),
    type: '{ a: string; b?: number; c?: boolean; d: { e: string; f: number }; g?: { h?: number } }',
    fast: true,
  },
  { schema: { type: 'array', minItems: 1, items: text }, type: 'string[]', fast: true },
  {
    schema: object({ a: { type: ['string', 'null'] } }),
    type: '{ a: string | null }',
    fast: false,
  },
  {
    schema: { ...object({ a: text }), additionalProperties: false },
    type: '{ a: string }',
    fast: false,
  },
  {
    schema: object({
      a: {
        anyOf: [
          { ...text, minLength: 3 },
          { ...text, maxLength: 1 },
        ],
      },
    }),
    type: '{ a: string }',
    fast: false,
  },
]

/** Bodies with something strange in them, for the first schema here and for others (`duoryn-bodies.ts`). */
const order = (more = '', customer = '"a"', price = '1', count = '1'): string =>
  `{"customer":${customer},"lines":[{"sku":"s","count":${count},"price":${price}}]${more}}`
const NAMED = [
  ...Object.values({ ...STRANGE_BODIES, ...HALVES }).filter((body) => typeof body === 'string'),
  order(),
  order(',"customer":"b"'),
  order(',"\\u0063ustomer":"b"'),
  order(',"more":{"a":1,"a":2}'),
  order(',"__proto__":{"customer":"b"}'),
  order(',"__proto__":null'),
  '{"__proto__":{"customer":"b"},"lines":[]}',
  order(`,"more":${'['.repeat(100)}${']'.repeat(100)}`),
  order(`,"more":${'['.repeat(300)}${']'.repeat(300)}`),
  order(`,"more":${'['.repeat(100_000)}${']'.repeat(100_000)}`),
  ...['1e400', '-1e400', '-0', '1e-400', '9007199254740993', `1${'0'.repeat(400)}`].flatMap((n) => [
    order('', '"a"', n),
    order('', '"a"', '1', n),
    order(`,"more":${n}`),
  ]),
  ...['"\\ud83d"', '"\\ude00"', '"\\ud83d\\ude00"', '""', 'null'].map((t) => order('', t)),
  `${order()} x`,
  order() + order(),
  `\ufeff${order()}`,
  '',
]

const random = randomOf(41)
const pick = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)] as T
const NUMBERS = [
  '0',
  '1',
  '-1',
  '2.0',
  '1e2',
  '-0',
  '1.5',
  '0.1',
  '1e999',
  '9007199254740993',
  '1e21',
]
const STRANGE = ['01', '1.', 'null', 'true', 'false', '[]', '{}', '"1"', '[1,]', 'nul', '']
const letters = [
  'a',
  'é',
  '😀',
  '\\n',
  '\\u0061',
  '\\ud83d\\ude00',
  '\\ud83d',
  '"x',
  '\t',
  ' ',
  'null',
]
const word = (): string =>
  `"${Array.from({ length: Math.floor(random() * 4) }, () => pick(random() < 0.9 ? letters.slice(0, 6) : letters)).join('')}"`
const space = (): string => (random() < 0.05 ? pick([' ', '\n', '\u00a0', '\t']) : '')

/** JSON that a schema may take: most of it does, and some of it is no JSON at all. */
function written(s: Schema): string {
  if (random() < 0.02) return pick(STRANGE)
  if (Array.isArray(s.enum)) return JSON.stringify(pick([...s.enum, ...s.enum, 'y']))
  if (Array.isArray(s.anyOf)) return written(pick(s.anyOf))
  if (Array.isArray(s.type)) return pick(['null', word()])
  if (s.type === 'string') return word()
  if (s.type === 'integer') return random() < 0.8 ? '3' : pick(NUMBERS)
  if (s.type === 'number') return pick(NUMBERS)
  if (s.type === 'boolean') return pick(['true', 'false'])
  if (s.type === 'array') {
    const items = Array.from({ length: Math.floor(random() * 4) }, () => written(s.items as Schema))
    return `[${items.join(`${space()},`)}]`
  }
  const fields = Object.entries((s.properties ?? {}) as Record<string, Schema>)
    .filter(([name]) => random() < ((s.required as string[]).includes(name) ? 0.98 : 0.6))
    .map(
      ([name, of]) =>
        `${random() < 0.05 ? `"\\u00${name.charCodeAt(0).toString(16)}${name.slice(1)}"` : `"${name}"`}${space()}:${written(of)}`,
    )
  if (random() < 0.05)
    fields.push(pick(['"more":1e999', '"a":"ab"', '"more":null', '"more":{"a":1,"a":2}']))
  return `{${fields.sort(() => random() - 0.5).join(',')}}${space()}`
}

test.skipIf(!COMPILER)(
  'what the fast way takes is what the long way makes of it',
  async () => {
    const route =
      "import { route, type Schema } from 'fyrqo/openapi'\nimport { json } from 'fyrqo/server'\n"
    const { code, endpoints, stays } = await duorynServer(
      root,
      new Map([
        ...BODIES.map(
          ({ type }, i) =>
            [
              join(root, `examples/basic/src/routes/api/b${i}/+server.ts`),
              `${route}export const POST = route({ body: null as unknown as Schema<${type}> }, (_ctx, { body: _body }) => json({ ok: true }))`,
            ] as const,
        ),
      ]),
      async () => [],
    )
    expect(stays).toEqual([])
    const nodes = new Map<string, CheckNode>()
    const { emitted, roots } = checksOf(
      Object.fromEntries(BODIES.map(({ schema }, i) => [`POST /${i}`, { body: schema }])),
      (name, node) => {
        nodes.set(name, node)
        return duorynCheck(name, node)
      },
    )
    const sure = new SureChecks(nodes)
    const readers = BODIES.map(({ schema }, i) => {
      const [input] = endpoints[i]?.inputs ?? []
      const check = roots.get(JSON.stringify(schema))
      if (!input || !check) throw new Error(`no input ${i}`)
      return { check, taker: input.taker, name: sure.reader(check, input) }
    })
    expect(readers.map(({ name }) => name !== undefined)).toEqual(BODIES.map(({ fast }) => fast))

    const texts = BODIES.map(({ schema }, i) =>
      readers[i]?.name ? [...NAMED, ...Array.from({ length: 4000 }, () => written(schema))] : [],
    )
    const loops = readers.flatMap(({ check, taker, name }, i) =>
      name
        ? `    for line in all[${i}].split("\\u0001") {
        let data = line.asBytes()
        var slow = ""
        match bodyJson(data) { Ok(v) { if v != Json.Missing { let c = ${check}(v, "", 0, false) if c.issues.len == 0 { slow = toJson(${taker}(c.value)) } } } Err(_e) { } }
        match ${name}(data) { Some(v) { print(if toJson(v) == slow { "same" } else { "wrong " + toJson(v) + " " + slow }) } None { print(if slow == "" { "none" } else { "slow" }) } }
    }`
        : [],
    )
    const input = Buffer.from(texts.map((all) => all.join('\u0001')).join('\u0002'))
    const server = 'packages/fyrqo/src/compiler/duoryn/server/server.duo'
    copyFileSync(join(root, server), join(folder, 'server.duo'))
    writeFileSync(
      join(folder, 'main.duo'),
      `use http\nuse web\nuse server\n${code.replaceAll(ENDPOINT_NEEDS, 'net')}\n${[...emitted, ...sure.code].join('\n')}\nfn main() uses input, console {\n    let all = tryText(readExact(${input.length})?)?.split("\\u0002")\n${loops.join('\n')}\n}`,
    )
    const command = /\.[cm]?js$/.test(COMPILER ?? '') ? [process.execPath] : []
    const run = Bun.spawnSync([...command, COMPILER ?? '', 'run', join(folder, 'main.duo')], {
      stdin: input,
    })
    expect(run.stderr.toString() + (run.success ? '' : run.stdout.toString())).toBe('')
    const got = run.stdout.toString().trimEnd().split('\n')
    expect(got.length).toBe(texts.flat().length)
    expect(got.filter((line) => line.startsWith('wrong'))).toEqual([])
    let at = 0
    for (const [i, all] of texts.entries()) {
      const said = got.slice(at, at + all.length)
      at += all.length
      if (!all.length) continue
      const count = (what: string): number => said.filter((line) => line === what).length
      // The comparison says something only when both come often.
      expect(Math.min(count('same'), count('none'))).toBeGreaterThan(20)
      // And JavaScript takes the same bodies.
      const taken = all.map((json) => {
        try {
          // `request.json()` leaves one mark at the start out.
          const value: unknown = JSON.parse(json.replace(/^\ufeff/, ''))
          return validate(BODIES[i]?.schema ?? {}, value, '', false).issues.length === 0
        } catch {
          return false
        }
      })
      // The long way takes no half of a pair, and nothing deeper than 512 levels.
      const refused = /\\ud83d(?!\\ude00)|(?<!\\ud83d)\\ude00|\[{512}/
      expect(
        all.filter((json, j) => !refused.test(json) && taken[j] !== (said[j] !== 'none')),
      ).toEqual([])
    }
  },
  60_000,
)
