import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type BuildResult, build } from '../../../src/cli/build.ts'
import { loadConfig } from '../../../src/cli/config.ts'
import type { BuildEnv } from '../../../src/cli/env.ts'

/** The strict tsconfig every fixture app has. */
export const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    exactOptionalPropertyTypes: true,
    jsx: 'preserve',
    jsxImportSource: 'fyrqo',
  },
})

/** A component that needs client JavaScript (it binds an event), with `imports` and `body` before it. */
export const island = (imports = '', body = ''): string => `${imports}
${body}
export function Cart() {
  return <button onClick={() => {}}>Add</button>
}
`

/** A page that renders the island in `src/components/Cart.tsx`. */
export const PAGE = `import { Cart } from '../components/Cart.tsx'
export default function Home() {
  return <Cart />
}
`

/** Temp projects for build tests: `create` writes one, `remove` deletes them all. */
export function projects(): {
  create: (files: Record<string, string | Uint8Array>) => string
  remove: () => void
} {
  const roots: string[] = []
  return {
    create(files) {
      // The real path: Bun names modules by it, and the tests compare paths.
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-app-')))
      roots.push(root)
      for (const [file, text] of Object.entries({ 'tsconfig.json': TSCONFIG, ...files })) {
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), text)
      }
      return root
    },
    remove() {
      for (const root of roots) rmSync(root, { recursive: true, force: true })
    },
  }
}

/** Lets the files of `root` import `fyrqo`, as an installed app does. */
export function linkFyrqo(root: string, { typescript = false } = {}): string {
  const modules = join(root, 'node_modules')
  mkdirSync(modules, { recursive: true })
  // For a build that has to know the types.
  if (typescript)
    symlinkSync(join(import.meta.dir, '../../../../../node_modules/typescript'), join(modules, 'typescript'), 'dir')
  symlinkSync(join(import.meta.dir, '../../..'), join(modules, 'fyrqo'), 'dir')
  return root
}

/**
 * An empty app with the types of Fyrqo, for tests that ask TypeScript about files that they make up. The framework itself
 * would do, but TypeScript reads all of its files each time.
 */
export function typedApp(): { root: string; remove: () => void } {
  const { create, remove } = projects()
  return { root: linkFyrqo(create({ 'package.json': '{"type":"module"}' }), { typescript: true }), remove }
}

/** Builds the project at `root` as `fyrqo build` does, with `env` as its environment. */
export async function buildApp(root: string, env: BuildEnv = {}): Promise<BuildResult> {
  return build(await loadConfig(root, 'production'), { env })
}

/** The message a build of `root` fails with, or `''` when it succeeds. */
export async function buildError(root: string, env: BuildEnv = {}): Promise<string> {
  try {
    await buildApp(root, env)
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}
