/**
 * The framework reads the platform of a request with `platformOf`. `ctx.platform` is the app's: to ask for it makes a
 * plain object of all that the host has, for each request (`src/server/context-parts.ts`).
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync, Visitor } from 'oxc-parser'

const SRC = join(import.meta.dir, '..', 'packages', 'fyrqo', 'src', 'server')

/** By file: how many, and why the app's is meant. */
const APPS: Record<string, readonly [number, string]> = {
  'context-parts.ts': [1, '`platformOf` itself, for a context that is a copy'],
  'jobs.ts': [2, "a job's context, whose platform is a plain object"],
  'route-handler.ts': [1, 'a channel hands it to the app'],
}

/** How often `source` reads `platform` of something named `ctx`. */
function readsIn(file: string, source: string): number {
  let count = 0
  new Visitor({
    MemberExpression({ object, property }) {
      if (object.type === 'Identifier' && object.name === 'ctx')
        if (property.type === 'Identifier' && property.name === 'platform') count++
    },
    VariableDeclarator({ id, init }) {
      if (id.type !== 'ObjectPattern' || init?.type !== 'Identifier' || init.name !== 'ctx') return
      for (const p of id.properties)
        if (p.type === 'Property' && p.key.type === 'Identifier' && p.key.name === 'platform')
          count++
    },
  }).visit(parseSync(file, source).program)
  return count
}

test('the server asks for no platform of the app', () => {
  const found = readdirSync(SRC)
    .map((f) => [f, readsIn(f, readFileSync(join(SRC, f), 'utf8'))] as const)
    .filter(([, count]) => count > 0)
  expect(Object.fromEntries(found)).toEqual(
    Object.fromEntries(Object.entries(APPS).map(([f, [count]]) => [f, count])),
  )
})

test('the check finds both ways to read it', () => {
  expect(
    readsIn('a.ts', 'const f = (ctx) => { const { url, platform } = ctx; return ctx.platform }'),
  ).toBe(2)
  expect(readsIn('a.ts', 'const f = (visit) => visit.platform')).toBe(0)
})
