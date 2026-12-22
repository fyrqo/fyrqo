import { type CompileMode, type CompileResult, compile } from './transform.ts'

type Graph = Map<string, { fingerprint: string; result: CompileResult }>

/** One dev app's transforms. Each pass replaces the graph, so removed files and old edits fall out. */
export class DevTransforms {
  private graphs: Record<CompileMode, Graph> = { dom: new Map(), ssr: new Map() }

  /** Reuse only pure, unchanged transforms. Bun still resolves imports and checks both graphs. */
  begin(mode: CompileMode): typeof compile {
    const previous = this.graphs[mode]
    const current: Graph = new Map()
    this.graphs[mode] = current
    return (source, path, options) => {
      const live = { ...options, live: true }
      // Translation depends on the whole catalog, including messages in other files.
      if (options.i18n) return compile(source, path, live)
      const fingerprint = new Bun.CryptoHasher('sha256')
        .update(source)
        .update(JSON.stringify(options))
        .digest('hex')
      const prior = current.get(path) ?? previous.get(path)
      const entry =
        prior?.fingerprint === fingerprint
          ? prior
          : { fingerprint, result: compile(source, path, live) }
      current.set(path, entry)
      return entry.result
    }
  }
}
