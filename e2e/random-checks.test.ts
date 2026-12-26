/**
 * End-to-end: random schemas and random route tables, which TypeScript and Rust have to read alike. An app has only the
 * few that somebody thought of. A small Rust program takes a schema with a value, or a table with a path, on its
 * standard input and answers with what `fyrqo::schema` or `fyrqo::router` make of it. The checks that a build prints
 * need a compiler, so it has a number of them inside. A difference is shown as the smallest case, with the seed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'
import * as fc from 'fast-check'
import { cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { validatorCode } from '../packages/fyrqo/src/cli/validator-code.ts'
import { SCHEMA_MAX_DEPTH } from '../packages/fyrqo/src/config/defaults/schema.ts'
import { schemaRules } from '../packages/fyrqo/src/openapi/rules.ts'
import { bindValidators, validate } from '../packages/fyrqo/src/openapi/validate.ts'
import { createMatcher } from '../packages/fyrqo/src/router/match.ts'
import { projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

const ROOT = join(import.meta.dir, '..')
const { create, remove } = projects()
const cargo = Bun.which(cargoBin())
/** `FYRQO_RANDOM_RUNS=200000 bun test e2e/random-checks.test.ts` searches longer. */
const RUNS = Number(process.env.FYRQO_RANDOM_RUNS ?? 5000)
/** `FYRQO_RANDOM_SEED=…` makes the printed checks of an earlier run again. */
const SEED = Number(process.env.FYRQO_RANDOM_SEED ?? Math.floor(Math.random() * 2 ** 31))
/** How many schemas the program has printed checks of. */
const PRINTED = 250

/* ------------------------------------------------------------ schemas and values */

type Schema = Record<string, unknown>

const one = <const T>(...all: T[]): fc.Arbitrary<T> => fc.constantFrom(...all)
/** Few names, so that a value often has those of its schema; some of them are special in JavaScript or in a pointer. */
const NAME = one(
  ...['a', 'b', 'c', '1', '0', 'a/b', 'a~b', ''],
  ...['__proto__', 'constructor', 'toString'],
)
const SMALL = one(-1, 0, 1, 2, 3, 0.5, 1e21, 1e-7)
const COUNT = one(0, 1, 2, 3)
const TYPE = one('string', 'number', 'integer', 'boolean', 'null', 'array', 'object')
/** JSON texts of values without a list or an object. */
const LEAF = one(
  ...['0', '-0', '1', '2', '3', '-1', '0.5', '1e21', '9007199254740993', 'true', 'false', 'null'],
  ...['"a"', '"ab"', '"\u{1f389}"', '""', '"1"', '"1.5"', '"true"', '"on"', '"2026-02-30"'],
  ...['"a@b.example"', '"01"', '" 1"', '"1e3"', '"\\u0000"'],
)
const VALUE = fc.letrec<{ value: string }>((tie) => ({
  value: fc.oneof(
    { maxDepth: 4, withCrossShrink: true },
    { weight: 2, arbitrary: LEAF },
    fc.array(tie('value'), { maxLength: 3 }).map((all) => `[${all.join(',')}]`),
    {
      weight: 2,
      arbitrary: fc
        .array(fc.tuple(NAME, tie('value')), { maxLength: 4 })
        .map((all) => `{${all.map(([name, v]) => `${JSON.stringify(name)}:${v}`).join(',')}}`),
    },
  ),
})).value

/** Sets an own key, also `__proto__`. */
const holding = (pairs: readonly (readonly [string, unknown])[]): Schema => {
  const out: Schema = {}
  for (const [key, value] of pairs)
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  return out
}
const parsed = (text: string): unknown => JSON.parse(text)

/** The rules of one schema, each there or not. `refs`: the pointers that it can lead to. */
function schemas(refs: readonly string[]): fc.Arbitrary<unknown> {
  return fc.letrec<{ schema: unknown }>((tie) => {
    const inner = tie('schema')
    const some = fc.array(inner, { minLength: 1, maxLength: 3 })
    /** Left out `without` times as often as it is there. */
    const maybe = <T>(arbitrary: fc.Arbitrary<T>, without = 5) =>
      fc.oneof({ weight: without, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary })
    const scalar = fc.record({
      type: maybe(fc.oneof(TYPE, fc.uniqueArray(TYPE, { minLength: 1, maxLength: 3 })), 1),
      const: maybe(VALUE.map(parsed), 12),
      enum: maybe(fc.array(VALUE.map(parsed), { minLength: 1, maxLength: 3 }), 10),
      minLength: maybe(COUNT),
      maxLength: maybe(COUNT),
      pattern: maybe(one('^a', '\\d+$', '^[a-z]*$', '.'), 10),
      format: maybe(one('email', 'date', 'date-time', 'uuid', 'uri', 'other'), 10),
      minimum: maybe(SMALL),
      maximum: maybe(SMALL),
      exclusiveMinimum: maybe(SMALL, 10),
      exclusiveMaximum: maybe(SMALL, 10),
      default: maybe(VALUE.map(parsed), 6),
    })
    const around = fc.record({
      type: maybe(
        one<string | string[]>('array', 'object', ['object', 'null'], ['array', 'string']),
        1,
      ),
      properties: maybe(fc.array(fc.tuple(NAME, inner), { maxLength: 4 }).map(holding), 1),
      required: maybe(fc.uniqueArray(NAME, { maxLength: 3 }), 2),
      additionalProperties: maybe(inner, 3),
      items: maybe(inner, 2),
      minItems: maybe(COUNT),
      maxItems: maybe(COUNT),
      default: maybe(VALUE.map(parsed), 8),
    })
    const combined = fc.record({
      type: maybe(TYPE, 6),
      allOf: maybe(some, 2),
      anyOf: maybe(some, 2),
      oneOf: maybe(some, 2),
      not: maybe(inner, 4),
      properties: maybe(fc.array(fc.tuple(NAME, inner), { maxLength: 2 }).map(holding), 5),
    })
    const present = (schema: Schema): Schema =>
      Object.fromEntries(Object.entries(schema).filter(([, value]) => value !== undefined))
    const forms: fc.WeightedArbitrary<unknown>[] = [
      { weight: 5, arbitrary: scalar.map(present) },
      { weight: 4, arbitrary: around.map(present) },
      { weight: 3, arbitrary: combined.map(present) },
      { weight: 1, arbitrary: fc.boolean() },
    ]
    if (refs.length)
      forms.push({
        weight: 3,
        arbitrary: fc
          .tuple(fc.constantFrom(...refs), maybe(TYPE, 6), maybe(inner, 6))
          .map(([$ref, type, items]) => present({ $ref, type, items })),
      })
    return { schema: fc.oneof({ maxDepth: 4, withCrossShrink: true }, ...forms) }
  }).schema
}

/** A whole schema, whose parts can lead to its definitions, to its own fields and to itself. */
const SCHEMA: fc.Arbitrary<Schema> = fc
  .tuple(
    schemas(['#/$defs/A', '#/$defs/B', '#/$defs/a~1b', '#']),
    schemas(['#/$defs/A', '#/$defs/B', '#']),
    schemas(['#/$defs/A', '#/$defs/B', '#']),
    schemas([]),
  )
  .map(([root, A, B, pointed]): unknown =>
    typeof root === 'object' && root !== null && JSON.stringify([root, A, B]).includes('"$ref"')
      ? { ...root, $defs: { A, B, 'a/b': pointed } }
      : root,
  )
  .filter((root): root is Schema => typeof root === 'object' && root !== null)
  // A build stops at any other.
  .filter((root) => schemaRules(root).problems.length === 0)

/** A value about as deep as a check looks, and a schema that goes all the way with it. */
const DEEP: fc.Arbitrary<{ schema: Schema; value: string }> = fc
  .tuple(
    fc.integer({ min: SCHEMA_MAX_DEPTH - 2, max: SCHEMA_MAX_DEPTH + 3 }),
    fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }),
    fc.oneof(LEAF, one('[]', '{}')),
    fc.nat(5),
  )
  .map(([depth, lists, leaf, form]) => {
    let value = leaf
    for (let i = 0; i < depth; i++)
      value = lists[i % lists.length] ? `[${value}]` : `{"a":${value}}`
    const inside = { items: { $ref: '#' }, properties: { a: { $ref: '#' } } }
    const forms: Schema[] = [
      { const: parsed(value) },
      { enum: ['a', parsed(value)] },
      inside,
      { anyOf: [{ type: 'number' }, inside] },
      { oneOf: [{ type: 'number' }, inside] },
      { ...inside, not: { type: 'number' } },
    ]
    return { schema: forms[form] ?? inside, value }
  })

/** One without `$ref`, `allOf`, `oneOf` and `not`, for which a build prints a check. */
const isPrinted = (schema: Schema): boolean => validatorCode({ one: { body: schema } }, 'js') !== ''

/* ------------------------------------------------------------ route tables */

const TABLE = fc
  .uniqueArray(
    fc
      .array(
        one('a', 'b', 'ab', 'a.b', 'é', 'a b', '(x)', '[p]', '[q]', '[[m]]', '[[n]]', '[...r]'),
        { maxLength: 4 },
      )
      // A name stands once in a pattern.
      .map((parts) => parts.filter((part, i) => !/\[/.test(part) || parts.indexOf(part) === i))
      .map((parts) => `/${parts.join('/')}`),
    { minLength: 1, maxLength: 7 },
  )
  .map((all) => [...all])
const PATH = fc
  .tuple(
    fc.array(
      one(
        ...['a', 'b', 'ab', 'a.b', 'aXb', '%C3%A9', 'a%20b', '(x)', 'c', '', '%2F', '%', '%E0%80'],
        ...['é', 'A', '%61', '\n', '\u2028', '%0A', '[p]', '.', 'a/b'],
      ),
      { maxLength: 5 },
    ),
    one('', '', '/', '//'),
  )
  .map(([parts, end]) => `/${parts.join('/')}${end}`)

/* ------------------------------------------------------------ the program */

const MAIN = `use fyrqo::{js::Value, router::Matcher, schema::{Issue, compiled as h, validate}};
use serde_json::{Value as Json, json};
use std::io::{BufRead, Write};

fn told(value: &Value, issues: &[Issue]) -> Json {
    let issues: Vec<Json> = issues.iter().map(|i| json!({ "path": i.path, "message": i.message })).collect();
    json!({ "value": value.to_json(), "issues": issues })
}

fn checked(asked: &Json) -> Json {
    let text = asked["value"].as_str().unwrap();
    let value = fyrqo::js::json_parse(text).unwrap_or_else(|e| panic!("{text}: {e:?}"));
    let strings = asked["strings"] == true;
    let Some(schema) = asked["printed"].as_str() else {
        let (value, issues) = validate(&asked["schema"], &value, "", strings);
        return told(&value, &issues);
    };
    let (_, check) = validators::RULES.iter().find(|(key, _)| *key == schema).unwrap();
    let mut issues = h::Issues::List(Vec::new());
    let value = check(&value, &h::Path::Root(""), &mut issues, strings);
    let h::Issues::List(issues) = issues else { unreachable!() };
    told(&value, &issues)
}

fn found(asked: &Json) -> Json {
    let table = asked["table"].as_array().unwrap().iter().filter_map(Json::as_str);
    match Matcher::new(table.map(|p| (p.to_owned(), p.to_owned()))).find(asked["path"].as_str().unwrap()) {
        Ok(Some((route, params))) => json!({ "route": route, "params": params.into_iter().collect::<Vec<_>>() }),
        Ok(None) => Json::Null,
        Err(_) => json!("malformed"),
    }
}

fn main() {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let asked: Json = serde_json::from_str(&line.unwrap()).unwrap();
        let answer = if asked["path"].is_string() { found(&asked) } else { checked(&asked) };
        writeln!(out, "{answer}").unwrap();
        out.flush().unwrap();
    }
}
`

let program: Subprocess<'pipe', 'pipe', 'inherit'> | undefined
let lines: AsyncIterator<string> | undefined
let printed: Schema[] = []

/** The lines of a stream, without their ends. */
async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let rest = ''
  const decoder = new TextDecoder()
  for await (const bytes of stream) {
    const all = (rest + decoder.decode(bytes, { stream: true })).split('\n')
    rest = all.pop() ?? ''
    yield* all
  }
}

/** What the program answers. */
async function rust(asked: Schema): Promise<unknown> {
  if (!program || !lines) throw new Error('The program does not run')
  program.stdin.write(`${JSON.stringify(asked)}\n`)
  program.stdin.flush()
  const { value, done } = await lines.next()
  if (done) throw new Error(`The program ended at ${JSON.stringify(asked)}`)
  return JSON.parse(value)
}

beforeAll(async () => {
  if (!cargo) return
  printed = await fc.sample(SCHEMA.filter(isPrinted), { numRuns: PRINTED, seed: SEED })
  const operations = Object.fromEntries(printed.map((body, i) => [i, { body }]))
  const dir = create({
    'Cargo.toml': `[package]
name = "random-checks"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { path = ${JSON.stringify(join(ROOT, 'crates/fyrqo'))} }
serde_json = { version = "1", features = ["preserve_order"] }

[workspace]
`,
    'src/main.rs': `${MAIN}\n${validatorCode(operations, 'rust')}`,
  })
  copyFileSync(join(ROOT, 'Cargo.lock'), join(dir, 'Cargo.lock'))
  const target = join(homedir(), '.cache/fyrqo/cargo-target')
  const built = Bun.spawn([cargo, 'build', '-q', '--target-dir', target], {
    cwd: dir,
    stdout: 'inherit',
    stderr: 'pipe',
  })
  const said = await new Response(built.stderr).text()
  expect(await built.exited, said).toBe(0)
  program = Bun.spawn([join(target, 'debug/random-checks')], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  })
  lines = linesOf(program.stdout)
  // The printed checks in JavaScript, bound as a server does.
  const file = join(dir, 'printed.js')
  writeFileSync(file, `export const bind = (app) => {${validatorCode(operations, 'js')}}`)
  const { bind }: { bind: (app: { bindValidators: typeof bindValidators }) => void } = await import(
    file
  )
  bind({ bindValidators: (factory) => (bound = factory) })
}, 900_000)
let bound: Parameters<typeof bindValidators>[0] | undefined
afterAll(async () => {
  bindValidators(() => new Map())
  program?.stdin.end()
  await program?.exited
  remove()
})

/** What `validate` says, as the program does. */
function typescript(schema: Schema, value: string, strings: boolean): unknown {
  const result = validate(schema, JSON.parse(value), '', strings)
  return { value: JSON.stringify(result.value) ?? null, issues: result.issues }
}

describe.skipIf(!cargo)('TypeScript and Rust read alike', () => {
  test('a value by a schema that is read while the server runs', async () => {
    await fc.assert(
      fc.asyncProperty(SCHEMA, VALUE, fc.boolean(), async (schema, value, strings) => {
        const answer = await rust({ schema, value, strings })
        expect(answer).toEqual(typescript(schema, value, strings))
      }),
      { numRuns: RUNS * 4 },
    )
  }, 600_000)

  test('a value that is about as deep as a check looks', async () => {
    await fc.assert(
      fc.asyncProperty(DEEP, async ({ schema, value }) => {
        const answer = await rust({ schema, value, strings: false })
        expect(answer).toEqual(typescript(schema, value, false))
      }),
      { numRuns: RUNS },
    )
  }, 600_000)

  test(`a value by a check that the build has printed (FYRQO_RANDOM_SEED=${SEED})`, async () => {
    const at = fc.nat(PRINTED - 1)
    await fc.assert(
      fc.asyncProperty(at, VALUE, fc.boolean(), async (i, value, strings) => {
        const schema = printed[i]
        if (!schema || !bound) throw new Error('Nothing is printed')
        bindValidators(() => new Map())
        const expected = typescript(schema, value, strings)
        const answer = await rust({ printed: JSON.stringify(schema), value, strings })
        expect(answer, `printed for Rust: ${JSON.stringify(schema)}`).toEqual(expected)
        bindValidators(bound)
        expect(
          typescript({ ...schema }, value, strings),
          `printed for JavaScript: ${JSON.stringify(schema)}`,
        ).toEqual(expected)
      }),
      { numRuns: RUNS * 4 },
    )
  }, 600_000)

  test('a path by a table of routes', async () => {
    await fc.assert(
      fc.asyncProperty(TABLE, PATH, async (table, path) => {
        const match = createMatcher(table.map((pattern) => ({ id: pattern, pattern, layouts: [] })))
        const found = (): unknown => {
          try {
            const at = match(path)
            return at && { route: at.route.pattern, params: Object.entries(at.params) }
          } catch (e) {
            if (e instanceof URIError) return 'malformed'
            throw e
          }
        }
        expect(await rust({ table, path })).toEqual(found())
      }),
      { numRuns: RUNS * 4 },
    )
  }, 600_000)
})
