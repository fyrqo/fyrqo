/**
 * Objects of packages that a server in Duoryn calls itself (RFC 0051): what `fyrqo.native` in a `package.json` says, the
 * `.duo` file that it names, and the functions of the program that call it.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { NativeSource, Natives } from '#compiler/duoryn'
import { isRecord } from '#config/guards'
import type { ResolvedConfig } from './config.ts'
import { compileDuo, type DuoConfig, DuoError, type DuoOutput } from './duo-compiler.ts'
import { packageName } from './packages.ts'

/** What a package says of its form. */
interface Native {
  readonly name: string
  /** Its `.duo` file. */
  readonly file: string
  /** The exports that are the object, or a function without arguments that gives it. */
  readonly exports: ReadonlySet<string>
  readonly parts: ReadonlySet<string>
  readonly asks: ReadonlySet<string>
  readonly calls: ReadonlySet<string> | undefined
}

/** A `.duo` file of a package, compiled. */
export interface NativeFile {
  readonly file: string
  readonly output: DuoOutput
}

/** What the program calls in the file: the names of the methods and their arguments, both as text. */
const CALL = 'call'

/** The folder of `name` as a file in `root` finds it. */
function folderOf(root: string, name: string): string | undefined {
  for (let dir = root; ; dir = dirname(dir)) {
    const at = join(dir, 'node_modules', name)
    if (existsSync(join(at, 'package.json'))) return at
    if (dirname(dir) === dir) return undefined
  }
}

const names = (list: unknown): ReadonlySet<string> =>
  new Set(Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [])

/** What the package `name` says of its form. `undefined`: it has none. */
export function nativeOf(root: string, name: string): Native | undefined {
  const dir = folderOf(root, name)
  if (!dir) return undefined
  const json: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const own = isRecord(json) && isRecord(json.fyrqo) ? json.fyrqo.native : undefined
  if (!isRecord(own) || typeof own.duoryn !== 'string') return undefined
  const file = resolve(dir, own.duoryn)
  return {
    name,
    file,
    exports: names(own.exports),
    parts: names(own.parts),
    asks: names(own.asks),
    calls: own.calls === undefined ? undefined : names(own.calls),
  }
}

/** The functions of the program that call those of the packages. `first`: the number of the first of their modules. */
export const boundCalls = (files: readonly NativeFile[], first: number): string[] =>
  files.map(({ output }, i) => {
    const needs = output.functions.find((fn) => fn.name === CALL)?.needs ?? []
    const uses = ` uses ${[...new Set([...needs, 'workspace'])].join(', ')}`
    return `private fn bound_${i}(path: Text, given: Text, again: Bool) -> Result<Text>${uses} {
    if !again { doesOnce() }
    match m${first + i}.${CALL}(path, given) { Ok(json) { return Ok(json) } Err(reason) { return Err(boundError(reason, again)) } }
}`
  })

/** Why the program can't call the function of a compiled file, or nothing. */
function unfit({ functions }: DuoOutput): string | undefined {
  const call = functions.find((fn) => fn.name === CALL)
  const fits = call?.takes.join() === 'Text,Text' && call.result === 'Result<Text>'
  return fits ? undefined : `it has no \`fn ${CALL}(path: Text, given: Text) -> Result<Text>\``
}

/** Where a build finds the objects. `used`: gets what was compiled. */
export function nativesOf(
  config: DuoConfig & Pick<ResolvedConfig, 'bindings'>,
  log: (message: string) => void,
  used: (files: readonly NativeFile[]) => void = () => {},
  compile: (config: DuoConfig, file: string) => Promise<DuoOutput> = compileDuo,
): NativeSource {
  return {
    env: new Map(Object.entries(config.bindings)),
    text: (file: string): string => readFileSync(file, 'utf8'),
    async open(packages: readonly string[]): Promise<Natives> {
      const known = new Map<string, Native>()
      const files: NativeFile[] = []
      for (const name of new Set(packages.map(packageName))) {
        const native = nativeOf(config.root, name)
        if (!native) continue
        try {
          const output = await compile(config, native.file)
          const why = unfit(output)
          if (why) throw new DuoError(why)
          known.set(name, native)
          files.push({ file: native.file, output })
        } catch (error) {
          // The package may need a newer Duoryn. Its JavaScript does the same.
          if (!(error instanceof DuoError)) throw error
          log(`${name} stays JavaScript, as its Duoryn form can't be compiled: ${error.message}`)
        }
      }
      used(files)
      return {
        calls: new Map([...known.keys()].map((name, i) => [name, `bound_${i}`])),
        taken: (source, imported) => {
          const native = source === packageName(source) ? known.get(source) : undefined
          return native?.exports.has(imported) ? { ...native, to: native.name } : undefined
        },
      }
    },
  }
}
