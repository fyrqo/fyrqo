import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { devApp } from '../../../src/cli/dev.ts'

/** The dev server of the app at `root`, without a port. */
export async function devServer(root: string) {
  const app = await devApp({ root, overrides: {} })
  return {
    app,
    async get(path: string, init?: RequestInit): Promise<Response> {
      const request = new Request(new URL(path, 'http://localhost'), init)
      const answer = await app.fetch(request, { upgrade: () => false, timeout: () => {} })
      if (!answer) throw new Error(`No answer for ${path}`)
      return answer
    },
    /** Writes a file, and waits for the message that the browser gets then. */
    edit: (file: string, source: string): Promise<string> =>
      new Promise((resolve) => {
        app.publish = resolve
        writeFileSync(join(root, file), source)
      }),
    stop: () => app.stop(),
  }
}
