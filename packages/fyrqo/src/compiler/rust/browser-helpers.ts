/**
 * Functions of the app that only the browser calls: `onMount(mountMap)`, with a `mountMap` in a file of its own that uses
 * `document`. The server has no part in them, so they stop no build. Where code of the server does call one, that is a
 * mistake, and the build says so. Without JavaScript beside the program the same holds for all that Rust has no form for.
 */
import { PortableError } from '../targets/errors.ts'
import { LANGUAGE } from '../targets/rules/language.ts'
import { EXIT } from './answers.ts'
import { rustStr } from './print.ts'
import { boxedName } from './recursion.ts'

/** A function as it stands in the program. */
interface Helper {
  /** The module and the name. */
  readonly mod: string
  readonly name: string
  readonly waits: boolean
  readonly params: number
}

const CALLED = /\bsuper::(\w+)::(\w+)/g

export class BrowserHelpers {
  /** The code of each function, by its path. `why`: it is one that only a browser can run. */
  private readonly all = new Map<string, { code: readonly string[]; why?: PortableError }>()

  /** `beside`: what Rust refuses may stay JavaScript, which only the names of a browser can't. */
  constructor(private readonly beside: boolean) {}

  /** Before the app is compiled once more. */
  clear(): void {
    this.all.clear()
  }

  /** The code of a function that no request starts: what `emit` makes, or an error in place of what only browsers have. */
  code({ mod, name, waits, params }: Helper, emit: () => string[]): string[] {
    const path = `${mod}::${name}`
    try {
      const code = emit()
      this.all.set(path, { code })
      return code
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      if (this.beside && error.rule !== LANGUAGE.browserGlobal.rule) throw error
      const takes = Array.from({ length: params }, (_, i) => `_${i}: fyrqo::Value`).join(', ')
      const code = [
        `pub ${waits ? 'async ' : ''}fn ${name}(${takes}) -> fyrqo::Result<fyrqo::Value, ${EXIT}> { Err(fyrqo::other(${rustStr(error.reason)}).into()) }`,
      ]
      this.all.set(path, { code, why: error })
      return code
    }
  }

  /** Stops the build where code that a request may start calls one of them, also through other functions. */
  check(compiled: readonly string[]): void {
    if (![...this.all.values()].some(({ why }) => why)) return
    let rest = compiled.join('\n')
    for (const { code } of this.all.values())
      for (const one of code) rest = rest.replace(one, () => '')
    const seen = new Set<string>()
    const waiting = [rest]
    for (const code of waiting)
      for (const [, mod = '', name = ''] of code.matchAll(CALLED)) {
        const path = [`${mod}::${name}`, ...this.unboxed(mod, name)].find((one) =>
          this.all.has(one),
        )
        const helper = path === undefined || seen.has(path) ? undefined : this.all.get(path)
        if (!path || !helper) continue
        if (helper.why) throw helper.why
        seen.add(path)
        waiting.push(helper.code.join('\n'))
      }
  }

  /** The path of the function that calls itself through a `boxed_` one. */
  private unboxed(mod: string, name: string): string[] {
    const own = name.slice(boxedName('').length)
    return name === boxedName(own) ? [`${mod}::${own}`] : []
  }
}
