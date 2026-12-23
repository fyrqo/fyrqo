/**
 * End-to-end: a form of the site's own arrives from a page with any `Referrer-Policy`, and one on another site does not.
 * The browser decides what `Origin` and `Sec-Fetch-Site` say, so this asks one.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium } from 'playwright-core'
import { createHandler } from '../packages/fyrqo/src/server/handler.ts'
import { SSRNode } from '../packages/fyrqo/src/server/runtime.ts'

const POLICIES = [
  'no-referrer',
  'no-referrer-when-downgrade',
  'origin',
  'origin-when-cross-origin',
  'same-origin',
  'strict-origin',
  'strict-origin-when-cross-origin',
  'unsafe-url',
]

const seen: (string | null)[] = []
const handler = createHandler({
  manifest: { islands: {}, loader: '' },
  routes: [
    {
      id: '/',
      pattern: '/',
      layouts: [],
      page: {
        loader: (ctx) => {
          ctx.setHeader('referrer-policy', ctx.url.searchParams.get('policy') ?? '')
          return { to: ctx.url.searchParams.get('to') ?? '/' }
        },
        action: () => ({ arrived: true }),
        default: ({ data, form }) =>
          new SSRNode(
            form
              ? '<p>arrived</p>'
              : `<form method="post" action="${Reflect.get(Object(data), 'to')}"><button>Send</button></form>`,
          ) as never,
      },
    },
  ],
})
const server = Bun.serve({
  port: 0,
  fetch: (request) => {
    if (request.method === 'POST') seen.push(request.headers.get('origin'))
    return handler(request, {})
  },
})
let browser: Browser

beforeAll(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})
afterAll(async () => {
  await browser?.close()
  await server.stop(true)
})

const own = `http://localhost:${server.port}/`
/** Sends the form of the page at `site` to `own`: the status of the answer and its text. */
async function send(site: string, policy: string): Promise<string> {
  const page = await browser.newPage()
  try {
    await page.goto(`${site}?${new URLSearchParams({ policy, to: own })}`)
    const [answer] = await Promise.all([page.waitForNavigation(), page.click('button')])
    return `${answer?.status()} ${await page.innerText('body')}`
  } finally {
    await page.close()
  }
}

test('a form of the site arrives, whatever its page says of the referrer', async () => {
  seen.length = 0
  for (const policy of POLICIES)
    expect([policy, await send(own, policy)]).toEqual([policy, '200 arrived'])
  // The policy hides the address of the page, also from its own site.
  expect(seen).toContain('null')
  expect(seen).toContain(own.slice(0, -1))
})

test('a form on another site does not, whatever its page says', async () => {
  const other = `http://127.0.0.1:${server.port}/`
  for (const policy of POLICIES) {
    const answer = await send(other, policy)
    // In the app's error page.
    expect([policy, answer.slice(0, 4)]).toEqual([policy, '403 '])
    expect(answer).toEndWith('Cross-site form submission')
  }
})
