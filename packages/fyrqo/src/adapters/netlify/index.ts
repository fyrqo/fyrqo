import { mkdirSync } from 'node:fs'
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
      await bundle(ctx, FUNCTION, fnDir, 'fyrqo-server.mjs', 'node')
      // Schedules (`src/jobs`): one scheduled function per cron, each a tick.
      const crons = hostCrons(
        jobsManifest(await builtJobs(ctx.serverEntry), Date.now(), () => {}),
        true,
      )
      for (const [i, cron] of crons.entries())
        await bundle(ctx, scheduled(cron), fnDir, `fyrqo-jobs-${i}.mjs`, 'node')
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
