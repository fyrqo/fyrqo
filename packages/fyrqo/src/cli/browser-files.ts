/**
 * Files an adapter needs besides the pages, compiled for the browser as the app's islands are: the background and
 * content scripts of a browser extension. The same rules hold: public variables only, no module of the server, and no
 * value of a server variable in what is written.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { BROWSER_DEFINE, builtInEnv, fyrqoPlugin } from '#compiler'
import {
  builtinGuard,
  display,
  serverOnlyMessage,
  serverOnlyReaches,
  testKitGuard,
} from './boundary.ts'
import { frameworkResolver } from './build.ts'
import type { ResolvedConfig } from './config.ts'
import { bundleCss } from './css-bundle.ts'
import {
  type BuildEnv,
  findSecrets,
  publicEnv,
  secrets,
  secretsMessage,
  serverEnvMessage,
} from './env.ts'

/** What an adapter can have compiled for the browser. */
export interface BrowserFiles {
  /** One script with all it imports. `iife` is a classic script, `esm` a module. `where` names it in messages. */
  script: (entry: string, out: string, format: 'esm' | 'iife', where: string) => Promise<void>
  /** One stylesheet of those files, in this order. */
  styles: (entries: string[], out: string) => Promise<void>
}

/** `inputs` takes the files the scripts are made of, for the bill of materials. */
export function browserFiles(
  config: ResolvedConfig,
  buildEnv: BuildEnv,
  inputs: string[],
): BrowserFiles {
  const env = publicEnv(config.env, buildEnv)
  const write = (out: string, text: string): void => {
    const scan = config.env.scan ? secrets(config.env, config.root, buildEnv) : []
    const leaked = findSecrets([{ file: relative(config.outDir, out), text }], scan)
    if (leaked.length > 0) throw new Error(secretsMessage(leaked, config.env.publicPrefix))
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, text)
  }
  return {
    async script(entry, out, format, where) {
      const serverEnv = new Map<string, string[]>()
      const { success, logs, outputs, metafile } = await Bun.build({
        entrypoints: [entry],
        root: config.root,
        // The compiler puts in the public values alone.
        env: 'disable',
        target: 'browser',
        format,
        // The browser loads this one file: what `import()` names is part of it.
        splitting: false,
        minify: true,
        metafile: true,
        define: { ...builtInEnv(false, config.service?.form?.name), ...BROWSER_DEFINE },
        plugins: [
          testKitGuard(config.root),
          frameworkResolver(config.root),
          builtinGuard(),
          fyrqoPlugin({
            mode: 'dom',
            root: config.root,
            env,
            slashes: config.app.trailingSlash,
            onServerEnv: (file, reads) => serverEnv.set(file, reads),
          }),
        ],
        throw: false,
      })
      const [built, ...more] = outputs
      if (!success || !built || !metafile) {
        const messages = new Set(logs.map((l) => `  ${l.message}`))
        throw new Error(`${where}:\n${[...messages].join('\n')}`)
      }
      const reaches = serverOnlyReaches(metafile, [entry], {
        root: config.root,
        dirs: config.serverOnly.dirs,
        label: where,
      })
      if (reaches.length > 0) throw new Error(serverOnlyMessage(reaches))
      if (serverEnv.size > 0) {
        const read = [...serverEnv].map(([file, reads]) => ({
          file: display(config.root, file),
          reads,
        }))
        throw new Error(serverEnvMessage(read, config.env.publicPrefix))
      }
      if (more.length > 0)
        throw new Error(
          `${where}: it needs more files than its own (${more.map((o) => o.path).join(', ')}). Put them in \`public/\` and ask the browser for their address.`,
        )
      for (const file of Object.keys(metafile.inputs))
        if (!file.includes(':')) inputs.push(resolve(file))
      write(out, await built.text())
    },
    async styles(entries, out) {
      // With its images and fonts inside: an address in it would be one of the site it is put on.
      write(out, bundleCss(entries, config.css.minify).css)
    },
  }
}
