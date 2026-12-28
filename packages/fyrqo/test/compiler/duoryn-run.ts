/**
 * Runs what the compiler writes in Duoryn beside the TypeScript it came from. The compiler of Duoryn is the file that
 * `FYRQO_DUORYN` names, in its portable edition. Without it, only the text can be looked at.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readError } from '../../src/compiler/duoryn/errors.ts'
import { type DuorynModule, duorynModules } from '../../src/compiler/duoryn/module.ts'
import type { Called } from '../../src/compiler/duoryn/print.ts'
import type { Type } from '../../src/compiler/targets/types.ts'
import { isRecord } from '../../src/config/guards.ts'

export const COMPILER = process.env.FYRQO_DUORYN

/** What a call came to: the text of its value as JSON has it, or its error. */
export type Outcome =
  | { value: string }
  | { error: string; status?: string }
  | { stopped: string }
  /** Only JavaScript can go on: a cut went through a character. */
  | { half: true }

type Call = (...args: readonly unknown[]) => unknown

const callIn = (module: unknown, name: string): Call => {
  const f = isRecord(module) || typeof module === 'function' ? Reflect.get(module, name) : undefined
  if (typeof f !== 'function') throw new Error(`There is no function ${name}.`)
  return (...args) => Reflect.apply(f, undefined, args)
}

function compiler(folder: string, ...args: string[]): void {
  if (!COMPILER) throw new Error('FYRQO_DUORYN names no compiler.')
  const { status, stdout, stderr } = spawnSync(process.execPath, [COMPILER, ...args], {
    cwd: folder,
    encoding: 'utf8',
  })
  if (status !== 0) throw new Error(`duoryn ${args.join(' ')}\n${stdout}${stderr}`)
}

/** Checks the module, builds it and gives its functions. */
export async function build(folder: string, code: string): Promise<(name: string) => Call> {
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'app.duo'), code)
  compiler(folder, 'check', 'app.duo')
  compiler(folder, 'build', 'app.duo', '--library', '-o', 'lib.js')
  const { default: load }: { default: unknown } = await import(
    `${pathToFileURL(join(folder, 'lib.js')).href}?${Date.now()}`
  )
  if (typeof load !== 'function') throw new Error('The library has no `load`.')
  const module = await WebAssembly.compile(readFileSync(join(folder, 'lib.wasm')))
  const functions: unknown = Reflect.apply(load, undefined, [module])
  return (name) => callIn(functions, name)
}

/** The value of a TypeScript function as it comes out of Duoryn: one missing value, and no `NaN` in JSON. */
function asDuoryn(value: unknown, type: Type): unknown {
  if (type.is === 'maybe')
    return value === null || value === undefined ? null : asDuoryn(value, type.of)
  if (type.is === 'nothing') return true
  if (type.is === 'list' && Array.isArray(value))
    return value.map((item) => asDuoryn(item, type.of))
  if (type.is !== 'record' || !isRecord(value)) return value
  const left: Record<string, unknown> = {}
  for (const name of type.fields.keys()) left[name] = null
  // The fields that are there, in the order that they have: a missing one is where its type has it.
  const there = Object.entries(value).filter(([, v]) => v !== undefined)
  const order = there.map(([name]) => name)
  const names = [...type.fields.keys()].filter((name) => order.includes(name))
  if (names.join() !== order.join()) return { order }
  for (const [name, item] of there) {
    const of = type.fields.get(name)
    if (!of) return { extra: name }
    left[name] = asDuoryn(item, of)
  }
  return left
}

const json = (value: unknown): string => JSON.stringify(value) ?? 'undefined'

/** The objects and lists in a value. */
function objectsIn(value: unknown, out = new Set<unknown>()): Set<unknown> {
  if (typeof value !== 'object' || value === null || out.has(value)) return out
  out.add(value)
  for (const item of Object.values(value)) objectsIn(item, out)
  return out
}

/** Whether the function gives something that it was given, or the same thing twice. */
async function givesBack(
  module: unknown,
  name: string,
  args: readonly unknown[],
): Promise<boolean> {
  try {
    const known = objectsIn([args, await callIn(module, name)(...args)])
    return [...objectsIn(await callIn(module, name)(...args))].some((object) => known.has(object))
  } catch {
    return false
  }
}

/** What the TypeScript function gives, also an async one. */
async function runScript(
  module: unknown,
  name: string,
  args: readonly unknown[],
  of: Called,
): Promise<Outcome> {
  try {
    return { value: json(asDuoryn(await callIn(module, name)(...args), of.gives)) }
  } catch (error) {
    if (!(error instanceof Error)) return { stopped: String(error) }
    if (error instanceof TypeError || error instanceof RangeError) return { stopped: error.message }
    const status: unknown = Reflect.get(error, 'status')
    return { error: error.message, ...(status === undefined ? {} : { status: String(status) }) }
  }
}

/** What the function in Duoryn gives. */
export function runDuoryn(call: Call, args: readonly unknown[]): Outcome {
  try {
    return { value: json(call(...args)) }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    const thrown = readError(error.message, Reflect.get(error, 'failed') !== false)
    if (thrown.is === 'half') return { half: true }
    if (thrown.is === 'stopped') return { stopped: thrown.message }
    return {
      error: thrown.message,
      ...(thrown.is === 'answer' ? { status: String(thrown.status) } : {}),
    }
  }
}

export interface Difference {
  name: string
  args: readonly unknown[]
  script: Outcome
  duoryn: Outcome
}

const SERVER = join(import.meta.dir, '../../src/server/responses.ts')

/**
 * Compiles `source` as a file of the app at `root` and calls its functions here and in Duoryn. `folder`: for what is
 * built. `more`: other files of the app, by their name. A call that JavaScript itself stops, with a `TypeError`, has to
 * stop in Duoryn as well. `halves`: the calls that Duoryn leaves to the JavaScript.
 */
export async function compared(
  root: string,
  folder: string,
  source: string,
  cases: readonly { name: string; calls: readonly (readonly unknown[])[] }[],
  more: Readonly<Record<string, string>> = {},
): Promise<{
  module: DuorynModule
  outcomes: Outcome[]
  differences: Difference[]
  halves: Difference[]
}> {
  const file = join(root, 'app.ts')
  const others = Object.entries(more).map(([name, text]) => [join(root, name), text] as const)
  const files = new Map([[file, source], ...others])
  // All of them, also those that JavaScript could tell from its own by the object that they give back.
  const module = (await duorynModules(root, files, [], 'duoryn')).get(file)
  if (!module) throw new Error('The compiler gave nothing.')
  const outcomes: Outcome[] = []
  const differences: Difference[] = []
  const halves: Difference[] = []
  const forScript = (await duorynModules(root, files)).get(file)
  if (module.code === undefined) return { module, outcomes, differences, halves }
  const functions = await build(join(folder, 'built'), module.code)
  const script = join(folder, 'app.ts')
  for (const [name, text] of Object.entries({ ...more, 'app.ts': source }))
    writeFileSync(join(folder, name), text.replace("'fyrqo/server'", JSON.stringify(SERVER)))
  const own: unknown = await import(pathToFileURL(script).href)
  for (const { name, calls } of cases) {
    const called = module.functions.get(name)
    if (!called) continue
    const call = functions(called.name)
    for (const args of calls) {
      const here = await runScript(own, name, args, called)
      const there = runDuoryn(call, args.map(given))
      outcomes.push(here)
      const alike =
        'half' in there || ('stopped' in here ? 'stopped' in there : json(here) === json(there))
      if ('half' in there) halves.push({ name, args, script: here, duoryn: there })
      const copied = forScript?.functions.has(name) && (await givesBack(own, name, args))
      if (copied) differences.push({ name, args, script: here, duoryn: { stopped: 'a copy' } })
      if (!alike) differences.push({ name, args, script: here, duoryn: there })
    }
  }
  return { module, outcomes, differences, halves }
}

/** An argument on its way into Duoryn, which has one missing value. */
const given = (value: unknown): unknown => (value === undefined ? null : value)
