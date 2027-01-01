/** The process of one `Translator`: the first message starts it, each other one is a task. */
import { type EngineReply, type EngineTask, startEngine, Translator } from './engine.ts'
import type { EngineFiles } from './models.ts'

const reply = (message: EngineReply): void => {
  process.send?.(message)
}

let translator: Promise<Translator> | undefined
process.on('message', async (data: EngineFiles | EngineTask) => {
  if ('wasm' in data) {
    translator = startEngine(data).then((engine) => new Translator(engine))
    // The first task tells of a failure.
    translator.catch(() => {})
    return
  }
  try {
    reply({ id: data.id, texts: (await translator)?.translate(data) ?? [] })
  } catch (e) {
    reply({ id: data.id, error: e instanceof Error ? e.message : String(e) })
  }
})
// The server is gone.
process.on('disconnect', () => process.exit())
