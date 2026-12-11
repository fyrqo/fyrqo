import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { type AdapterContext, bundle } from '#adapters/utils'
import { HANDLER } from './handler.ts'

/**
 * Builds `dist/lambda/index.mjs` (handler: `index.handler`) and `dist/lambda/client` for S3/CloudFront.
 * Route the build's files (`/_fyrqo/*`, or your `assetsPrefix`) and public files to S3, everything else to the
 * function URL.
 */
export function awsLambdaAdapter(): {
  name: string
  serverTarget: 'node'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: 'fyrqo/adapters/aws-lambda',
    serverTarget: 'node',
    async build(ctx) {
      const out = join(ctx.outDir, 'lambda')
      await bundle(ctx, HANDLER, out, 'index.mjs', 'node')
      cpSync(ctx.clientDir, join(out, 'client'), { recursive: true })
      ctx.log(
        `aws lambda: ${join(out, 'index.mjs')} (handler index.handler); static files: ${join(out, 'client')}`,
      )
    },
  }
}
