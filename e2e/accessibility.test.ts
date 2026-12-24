import { expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import axe from 'axe-core'
import { chromium } from 'playwright-core'
import { posts } from '../examples/blog/src/lib/posts.ts'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'

const examples = join(import.meta.dir, '../examples')
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

/** Where each `+error.tsx` of the examples is the answer, and with which status. */
const ERRORS: Record<string, Record<string, number>> = {
  // The last one is a visitor whom the guard of a layout does not let in.
  '/+error.tsx': { '/errors/crash': 500, '/errors/private': 403, '/errors/teams/blue': 403 },
  '/errors/teams/[team]/+error.tsx': { '/errors/teams/blue/billing?as=blue': 403 },
  '/errors/teams/[team]/billing/+error.tsx': {
    '/errors/teams/blue/billing?as=blue&role=owner&invoice=1': 410,
  },
}

/** The addresses to visit for the file `route`. */
function paths(example: string, route: string): string[] {
  const errors = ERRORS[route]
  if (errors) return Object.keys(errors)
  // Their loaders throw: they are visited for the error page above.
  if (route === '/errors/crash' || route === '/errors/private') return []
  // The layouts there let in the team's members, and to the bills its owner.
  if (route.startsWith('/errors/teams/[team]'))
    return [`${route.replace('[team]', 'blue').replace('+404.tsx', 'missing')}?as=blue&role=owner`]
  if (route.endsWith('/+404.tsx')) return [route.replace('+404.tsx', 'missing')]
  if (example === 'i18n') return ['', '/es', '/ar', '/fr'].map((prefix) => prefix + route)
  if (route === '/blog/[slug]') return posts.map((post) => `/blog/${post.slug}`)
  if (route === '/titles/[slug]') return ['/titles/a', '/titles/b']
  if (route === '/greet/[name]') return ['/greet/World']
  if (route.includes('[')) throw new Error(`Missing accessibility fixture for ${route}`)
  return [route]
}

test('every example page meets the automated WCAG 2.2 A and AA checks', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
    args: ['--no-sandbox'],
  })
  const failures: string[] = []
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    for (const configFile of new Bun.Glob('*/fyrqo.config.ts').scanSync({ cwd: examples })) {
      const example = configFile.slice(0, configFile.indexOf('/'))
      const root = join(examples, example)
      const pages = [
        ...new Bun.Glob('**/+{page,404,error}.tsx').scanSync({ cwd: `${root}/src/routes` }),
      ]
      if (!pages.length) continue
      const config = await loadConfig(
        root,
        'production',
        {},
        example === 'services' ? 'web' : undefined,
      )
      // Exercise the same SSR entry across hosts. Native functions run through the addon.
      config.backend.runtime = 'ts'
      config.rust.release = false
      config.rust.jobs = 1
      const outDir = join(config.workDir, 'axe', String(process.pid))
      try {
        const { clientDir, serverEntry } = await build(config, { outDir })
        const { handler }: { handler: (request: Request, platform: unknown) => Promise<Response> } =
          await import(serverEntry)
        const files = new Set(new Bun.Glob('**/*').scanSync({ cwd: clientDir }))
        // What the Worker's `onStart` uses.
        const kv = { get: async () => null, put: async () => {} }
        const platform = { env: { GREETING: 'Hello', KV: kv } }
        const server = Bun.serve({
          port: 0,
          hostname: '127.0.0.1',
          fetch(req) {
            const file = new URL(req.url).pathname.slice(1)
            return files.has(file)
              ? new Response(Bun.file(join(clientDir, file)))
              : handler(req, platform)
          },
        })
        try {
          for (const file of pages) {
            const route = `/${file}`.replace(/\/\+page\.tsx$/, '') || '/'
            for (const path of paths(example, route)) {
              const response = await page.goto(new URL(path, server.url).href)
              const status = ERRORS[route]?.[path] ?? (route.endsWith('/+404.tsx') ? 404 : 200)
              expect(response?.status(), example + path).toBe(status)
              await page.evaluate(axe.source)
              for (const colorScheme of ['light', 'dark'] as const) {
                await page.emulateMedia({ colorScheme })
                const result = await page.evaluate<axe.AxeResults>(
                  `axe.run(document, {runOnly:{type:'tag',values:${JSON.stringify(tags)}}})`,
                )
                for (const issue of result.violations)
                  for (const node of issue.nodes)
                    failures.push(
                      `${colorScheme} ${example}${path} ${issue.id} ${node.target} ${node.failureSummary}`,
                    )
              }
            }
          }
        } finally {
          server.stop(true)
        }
      } finally {
        rmSync(outDir, { recursive: true, force: true })
      }
    }
  } finally {
    await browser.close()
  }
  expect(failures).toEqual([])
}, 180_000)
