import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type AdapterContext, bundle, remoteRegex, writeHeaders } from '#adapters/utils'
import { builtJobs, hostCrons, jobsManifest } from '#jobs'

const FUNCTION = `import { handler } from __SERVER_ENTRY__

export default (request, context) => handler(request, context?.ip
  ? Object.assign(Object.create(context), { clientAddress: context.ip })
  : context)

export const config = { path: '/*', preferStatic: true }
`

/** A scheduled function: Netlify runs it on `schedule` (UTC), and it ticks the app's schedules. */
const scheduled = (schedule: string): string => `import { handler } from __SERVER_ENTRY__

export default async () => {
  await handler.jobs?.scheduled(Date.now(), {})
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
 * function to `.netlify/functions-internal`, where Netlify picks up framework functions.
 */
export function netlifyAdapter(): {
  name: string
  serverTarget: 'node'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/netlify',
    serverTarget: 'node',
    async build(ctx) {
      const fnDir = join(ctx.root, '.netlify', 'functions-internal')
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
      ctx.log(`  netlify.toml → [build] publish = "${relative(ctx.root, ctx.clientDir)}"`)
      // `<Image>` with `images.loader: 'netlify'`: remote sources must be allowed by the Image CDN.
      if (ctx.images?.loader === 'netlify' && ctx.images.remote.length > 0)
        ctx.log(
          `  netlify.toml → [images] remote_images = ${JSON.stringify(ctx.images.remote.map(remoteRegex))}`,
        )
    },
  }
}
