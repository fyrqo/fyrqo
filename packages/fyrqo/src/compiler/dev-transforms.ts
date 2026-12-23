import type { ReactiveLookup } from './reactive-imports.ts'
import { type CompileMode, type CompileResult, compile } from './transform.ts'

/** A question about an imported hook, and the answer the result was compiled with. */
type Asked = [question: Parameters<ReactiveLookup>, answer: ReturnType<ReactiveLookup>]
type Graph = Map<string, { fingerprint: string; asked: Asked[]; result: CompileResult }>

/** One dev app's transforms. Each pass replaces the graph, so removed files and old edits fall out. */
export class DevTransforms {
  private graphs: Record<CompileMode, Graph> = { dom: new Map(), ssr: new Map() }

  /** Reuse only pure, unchanged transforms. Bun still resolves imports and checks both graphs. */
  begin(mode: CompileMode): typeof compile {
    const previous = this.graphs[mode]
    const current: Graph = new Map()
    this.graphs[mode] = current
    return (source, path, { files, ...options }) => {
      const asked: Asked[] = []
      const { reactive } = options
      const live = {
        ...options,
        live: true,
        ...(files ? { files } : {}),
        // An edit of the hook's module changes the answer, and with it this module.
        ...(reactive
          ? {
              reactive: (...question: Parameters<ReactiveLookup>) => {
                const answer = reactive(...question)
                asked.push([question, answer])
                return answer
              },
            }
          : {}),
      }
      // Translation depends on the whole catalog, including messages in other files.
      if (options.i18n) return compile(source, path, live)
      const fingerprint = new Bun.CryptoHasher('sha256')
        .update(source)
        .update(JSON.stringify(options))
        .digest('hex')
      const prior = current.get(path) ?? previous.get(path)
      if (files) files.asked = false
      const same =
        prior?.fingerprint === fingerprint &&
        prior.asked.every(([question, answer]) => reactive?.(...question) === answer)
      const entry = same ? prior : { fingerprint, asked, result: compile(source, path, live) }
      // What a page's statements change may be written in another file: then an edit there counts too.
      if (!files?.asked) current.set(path, entry)
      return entry.result
    }
  }
}
