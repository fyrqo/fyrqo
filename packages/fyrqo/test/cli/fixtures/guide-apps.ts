import { Database } from 'bun:sqlite'
import { dirname, join, relative } from 'node:path'
import { type LoadAppOptions, type LoadedApp, loadApp } from '../../../src/cli/testing/app.ts'
import { linkFyrqo, projects } from './app.ts'
import { withImports } from './guide.ts'

/** The names the samples leave to the reader's imports. */
const FYRQO = {
  defineConfig: 'fyrqo/config',
  problem: 'fyrqo/openapi',
  route: 'fyrqo/openapi',
  s: 'fyrqo/openapi',
  channel: 'fyrqo/realtime',
  error: 'fyrqo/server',
  json: 'fyrqo/server',
  redirect: 'fyrqo/server',
}

/** The config of an app with sessions and a database. */
export const CONFIG = `import { sessions } from 'fyrqo/plugins'
  export default defineConfig({
    plugins: [sessions()],
    data: { db: { driver: 'sqlite', path: 'app.db' } },
  })`

/** The database of the app in `root`, with `tables`. */
export function withTables(root: string, tables: string): Database {
  const db = new Database(join(root, 'app.db'))
  db.exec(tables)
  return db
}

/** Apps made of the guide's samples: `write` one, `load` it for the TypeScript handler, `close` them all. */
export function guideApps(): {
  /** Writes an app of `files`. `own`: the app's file that has each name the samples use. */
  write: (files: Record<string, string>, own?: Record<string, string>) => string
  load: (root: string, options?: LoadAppOptions) => Promise<LoadedApp>
  close: () => Promise<void>
} {
  const { create, remove } = projects()
  const apps: LoadedApp[] = []
  return {
    write(files, own = {}) {
      const root = create(
        Object.fromEntries(
          Object.entries(files).map(([file, code]) => {
            const local = Object.entries(own).map(([name, from]) => [
              name,
              `./${relative(dirname(file), from)}`,
            ])
            const names = { ...FYRQO, ...Object.fromEntries(local) }
            return [file, /^src.*\.tsx?$|config\.ts$/.test(file) ? withImports(code, names) : code]
          }),
        ),
      )
      return linkFyrqo(root)
    },
    async load(root, options) {
      const app = await loadApp(root, options)
      apps.push(app)
      return app
    },
    async close() {
      for (const app of apps) await app.close()
      remove()
    },
  }
}
