import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type AdapterContext, bundle, remoteRegex, writeHeaders } from '#adapters/utils'
import { appName, serviceName } from '#adapters/utils/names'
import { hostRoot } from '#adapters/utils/paths'
import { builtJobs, hostCrons, jobsManifest } from '#jobs'

const FUNCTION = `import { handler } from __SERVER_ENTRY__
import { varyByQuery } from ${JSON.stringify(join(import.meta.dir, 'vary.ts'))}

export default (request, context) => handler(request, Object.assign(Object.create(context ?? null), {
  varyByQuery,
  ...(context?.ip ? { clientAddress: context.ip } : {}),
}))

export const config = { path: '/*', preferStatic: true }
`

/** A scheduled function: Netlify runs it on `schedule` (UTC), and it ticks the app's schedules. */
const scheduled = (schedule: string): string => `import { handler } from __SERVER_ENTRY__
import { background } from ${JSON.stringify(join(import.meta.dir, '..', 'utils', 'background.ts'))}

// The function ends when the jobs are done, with the ones they send.
export default async () => {
  const { waitUntil, done } = background()
  await handler.jobs?.scheduled(Date.now(), { waitUntil })
  await done()
}

export const config = { schedule: ${JSON.stringify(schedule)} }
`

/** Netlify packs only the files it sees a function use: the packages the build copied next to it are named. */
const withPackages = (code: string): string =>
  code.replace(
    'config = {',
    "config = { includedFiles: ['.netlify/functions-internal/node_modules/**'],",
  )

/**
 * Netlify Functions v2 (web-standard Request/Response). Publishes `dist/client` and writes the
 * function to `.netlify/functions-internal`, where Netlify picks up framework functions; a service's
 * to its own `dist/<name>/netlify/functions`.
 */
export function netlifyAdapter(): {
  name: string
  serverTarget: 'node'
  system: 'linux-x64'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/netlify',
    serverTarget: 'node',
    system: 'linux-x64',
    async build(ctx) {
      const internal = join(ctx.root, '.netlify', 'functions-internal')
      const inRoot = hostRoot(ctx, 'NETLIFY', '.netlify/functions-internal') === ctx.root
      const fnDir = inRoot ? internal : join(ctx.outDir, 'netlify', 'functions')
      // Netlify deploys every function in its folder: none of an earlier build may stay there.
      for (const file of existsSync(internal) ? readdirSync(internal) : [])
        if (file.startsWith('fyrqo-')) rmSync(join(internal, file), { recursive: true })
      mkdirSync(fnDir, { recursive: true })
      // `fyrqo build` empties `dist`, not this folder.
      rmSync(join(fnDir, 'node_modules'), { recursive: true, force: true })
      const packages = existsSync(join(ctx.outDir, 'node_modules'))
      const add = (code: string, file: string): Promise<void> =>
        bundle(ctx, packages ? withPackages(code) : code, fnDir, file, 'node')
      await add(FUNCTION, 'fyrqo-server.mjs')
      // Schedules (`src/jobs`): one scheduled function per cron, each a tick.
      const crons = hostCrons(
        jobsManifest(await builtJobs(ctx.serverEntry), Date.now(), () => {}),
        true,
      )
      for (const [i, cron] of crons.entries()) await add(scheduled(cron), `fyrqo-jobs-${i}.mjs`)
      writeHeaders(ctx.clientDir, ctx)
      ctx.log(`netlify: function ${join(fnDir, 'fyrqo-server.mjs')}`)
      if (crons.length > 0) ctx.log(`  scheduled functions for the jobs: ${crons.join(', ')}`)
      const publish = relative(ctx.root, ctx.clientDir)
      ctx.log(
        inRoot || !ctx.service
          ? `  netlify.toml → [build] publish = "${publish}"`
          : `  deploy: netlify deploy --no-build --dir ${publish} --functions ${relative(ctx.root, fnDir)} --site ${serviceName(appName(ctx.root), ctx.service.name)}`,
      )
      // `<Image>` with the loader `netlify`: remote sources must be allowed by the Image CDN.
      if (ctx.images && ctx.images.remote.length > 0)
        ctx.log(
          `  netlify.toml → [images] remote_images = ${JSON.stringify(ctx.images.remote.map(remoteRegex))}`,
        )
    },
  }
}
