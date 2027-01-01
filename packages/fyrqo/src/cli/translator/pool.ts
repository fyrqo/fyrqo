/** The workers of the translator, one for each CPU it may use. A text is translated once and remembered for a while. */
import { fileURLToPath } from 'node:url'
import {
  TRANSLATOR_KEPT,
  TRANSLATOR_MODELS_LOADED,
  TRANSLATOR_PATIENCE,
  TRANSLATOR_TASK_CHARACTERS,
  TRANSLATOR_WAITING,
} from '#config/defaults-translator'
import type { EngineReply, EngineTask } from './engine.ts'
import type { EngineFiles, ModelFiles, ModelStore } from './models.ts'

/** More waits than the server can do soon. */
export class Overloaded extends Error {}

interface Job {
  way: string[]
  files: ModelFiles[]
  texts: string[]
  characters: number
  since: number
  done: (texts: string[]) => void
  failed: (error: Error) => void
}
/** One process with an engine. */
interface Crew {
  send(message: EngineFiles | EngineTask): void
  end(): void
  job: Job | undefined
  /** The directions whose models it has, and since when it has just these. */
  has: Set<string>
  since: number
}

/** Starts the process of a worker. Its memory goes back to the machine when it ends, and its crash stops no other one. */
export type StartWorker = (on: {
  reply: (reply: EngineReply) => void
  stopped: (why: string) => void
}) => Pick<Crew, 'send' | 'end'>

const startWorker: StartWorker = ({ reply, stopped }) => {
  const child = Bun.spawn(
    [process.execPath, fileURLToPath(new URL('./worker.ts', import.meta.url))],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
      ipc: reply,
      onExit: (_child, code, signal) => stopped(`A translator stopped (${signal ?? code})`),
    },
  )
  return { send: (message) => child.send(message), end: () => child.kill() }
}

export class TranslatorPool {
  private readonly crews: Crew[] = []
  /** What waits, by direction. */
  private readonly waiting = new Map<string, Job[]>()
  private characters = 0
  private next = 0
  /** Translations by direction and text, the last used at the end. */
  private readonly kept = new Map<string, string>()
  private readonly coming = new Map<string, Promise<string>>()

  constructor(
    private readonly store: Pick<ModelStore, 'way' | 'files'>,
    private readonly engine: EngineFiles,
    private readonly size: number,
    private readonly worker: StartWorker = startWorker,
  ) {}

  /** Translates messages from one language into another; nothing when there are no models for it. */
  async translate(
    from: string,
    to: string,
    texts: readonly string[],
  ): Promise<string[] | undefined> {
    const way = this.store.way(from, to)
    if (!way) return undefined
    if (!way.length) return [...texts]
    const files = await Promise.all(way.map((w) => this.store.files(w)))
    const named = (text: string) => `${way.join('+')} ${text}`
    const fresh = [...new Set(texts)].filter((t) => {
      const known = this.kept.get(named(t))
      if (known === undefined) return !this.coming.has(named(t))
      this.keep(named(t), known)
      return false
    })
    const found = new Map(
      texts.map((t): [string, string | Promise<string> | undefined] => [
        t,
        this.kept.get(named(t)) ?? this.coming.get(named(t)),
      ]),
    )
    for (const part of parts(fresh)) {
      const work = this.run(way, files, part)
      part.forEach((text, i) => {
        const one = work.then((out) => out[i] ?? '')
        this.coming.set(named(text), one)
        found.set(text, one)
        one
          .then(
            (translated) => this.keep(named(text), translated),
            () => {},
          )
          .finally(() => this.coming.delete(named(text)))
      })
    }
    return Promise.all(texts.map(async (t) => (await found.get(t)) ?? ''))
  }

  private keep(name: string, text: string): void {
    this.kept.delete(name)
    this.kept.set(name, text)
    const [oldest] = this.kept.keys()
    if (this.kept.size > TRANSLATOR_KEPT && oldest !== undefined) this.kept.delete(oldest)
  }

  private run(way: string[], files: ModelFiles[], texts: string[]): Promise<string[]> {
    const characters = texts.reduce((sum, t) => sum + t.length, 0)
    if (this.characters + characters > TRANSLATOR_WAITING)
      return Promise.reject(new Overloaded('Too many texts are waiting'))
    this.characters += characters
    return new Promise((done, failed) => {
      const job = { way, files, texts, characters, since: Date.now(), done, failed }
      const queue = this.waiting.get(way.join('+'))
      if (queue) queue.push(job)
      else this.waiting.set(way.join('+'), [job])
      this.start()
    })
  }

  /** Gives waiting work to idle workers. */
  private start(): void {
    for (let next = this.pick(); next; next = this.pick()) {
      const { job, crew } = next
      const name = job.way.join('+')
      const queue = this.waiting.get(name)
      queue?.shift()
      if (!queue?.length) this.waiting.delete(name)
      crew.job = job
      for (const w of job.way)
        if (!crew.has.has(w)) {
          crew.has.add(w)
          crew.since = Date.now()
        }
      crew.send({ id: this.next++, way: job.way, files: job.files, texts: job.texts })
    }
  }

  /**
   * The next job, with a worker for it. To load a model takes as long as many texts, so a worker stays with its
   * languages: it changes for one that no worker has, and when it has nothing else to do.
   */
  private pick(): { job: Job; crew: Crew } | undefined {
    const idle = this.crews.filter((c) => !c.job)
    if (!idle.length && this.crews.length >= this.size) return undefined
    const heads = [...this.waiting.values()].flatMap((queue) => queue.slice(0, 1))
    heads.sort((a, b) => a.since - b.since)
    const knows = (crew: Crew, { way }: Job) => way.every((w) => crew.has.has(w))
    const alone = heads.find((job) => !this.crews.some((c) => knows(c, job)))
    const settled = idle.filter((c) => Date.now() - c.since >= TRANSLATOR_PATIENCE)
    if (alone && (settled.length || this.crews.length < this.size))
      return { job: alone, crew: this.crewFor(alone, settled) }
    for (const job of heads) {
      const crew = idle.find((c) => knows(c, job))
      if (crew) return { job, crew }
    }
    const [oldest] = heads
    return oldest && { job: oldest, crew: this.crewFor(oldest, idle) }
  }

  /** A worker that can have the models of a job: a new one, one of `idle` with room, or one in the place of another. */
  private crewFor({ way }: Job, idle: readonly Crew[]): Crew {
    if (this.crews.length < this.size) return this.hire()
    const roomy = idle.find((c) => new Set([...c.has, ...way]).size <= TRANSLATOR_MODELS_LOADED)
    if (roomy) return roomy
    if (idle[0]) this.dismiss(idle[0])
    return this.hire()
  }

  private hire(): Crew {
    const end = (settle: (job: Job) => void) => {
      const { job } = crew
      crew.job = undefined
      if (job) {
        this.characters -= job.characters
        settle(job)
      }
      this.start()
    }
    /** After an error nobody knows what its memory holds: another one takes its place. */
    const replace = (why: string) => {
      if (!this.dismiss(crew)) return
      end((job) => job.failed(new Error(why)))
    }
    const crew: Crew = {
      ...this.worker({
        reply: (reply) =>
          'texts' in reply ? end((job) => job.done(reply.texts)) : replace(reply.error),
        stopped: replace,
      }),
      job: undefined,
      has: new Set(),
      since: 0,
    }
    crew.send(this.engine)
    this.crews.push(crew)
    return crew
  }

  /** Ends a worker. `false` when it was ended before. */
  private dismiss(crew: Crew): boolean {
    const at = this.crews.indexOf(crew)
    if (at < 0) return false
    this.crews.splice(at, 1)
    crew.end()
    return true
  }

  close(): void {
    for (const crew of this.crews.splice(0)) crew.end()
  }
}

/** Texts in parts of about the same length, so that all workers have a share of a long page. */
function* parts(texts: readonly string[]): Generator<string[]> {
  let part: string[] = []
  let characters = 0
  for (const text of texts) {
    if (part.length && characters + text.length > TRANSLATOR_TASK_CHARACTERS) {
      yield part
      part = []
      characters = 0
    }
    part.push(text)
    characters += text.length
  }
  if (part.length) yield part
}
