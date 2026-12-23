import { cpSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type AdapterContext, bundle } from '#adapters/utils'
import { builtJobs } from '#jobs'
import { HANDLER } from './handler.ts'

/**
 * Builds `dist/lambda/index.mjs` (handler: `index.handler`, or `index.stream` for a function URL that streams its
 * answers) and `dist/lambda/client` for S3/CloudFront.
 * Route the build's files (`/_fyrqo/*`, or your `assetsPrefix`) and public files to S3, everything else to the
 * function: behind a function URL, API Gateway or a load balancer.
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
      if (Object.keys(await builtJobs(ctx.serverEntry)).length) {
        const path = join(out, 'jobs-schedule.json')
        writeFileSync(
          path,
          JSON.stringify(
            {
              Parameters: { FunctionArn: { Type: 'String' }, SchedulerRoleArn: { Type: 'String' } },
              Resources: {
                QueueTick: {
                  Type: 'AWS::Scheduler::Schedule',
                  Properties: {
                    ScheduleExpression: 'rate(1 minute)',
                    FlexibleTimeWindow: { Mode: 'OFF' },
                    Target: {
                      Arn: { Ref: 'FunctionArn' },
                      RoleArn: { Ref: 'SchedulerRoleArn' },
                      Input: JSON.stringify({
                        source: 'aws.events',
                        'detail-type': 'Scheduled Event',
                      }),
                    },
                  },
                },
              },
            },
            null,
            2,
          ),
        )
        ctx.log(
          `aws lambda jobs: deploy ${path} with FunctionArn and SchedulerRoleArn to run retries and schedules`,
        )
      }
      cpSync(ctx.clientDir, join(out, 'client'), { recursive: true })
      ctx.log(
        `aws lambda: ${join(out, 'index.mjs')} (handler index.handler, or index.stream for a function URL in RESPONSE_STREAM mode); static files: ${join(out, 'client')}`,
      )
    },
  }
}
