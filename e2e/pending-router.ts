import type { Page } from 'playwright-core'

/** Hold the router download until the first action has finished on the server-rendered page. */
export async function withPendingRouter(
  page: Page,
  url: string,
  act: () => Promise<void>,
): Promise<void> {
  const resume = Promise.withResolvers<void>()
  const router = /\/fyrqo-router-[^/]+\.js$/
  await page.route(
    router,
    async (route) => {
      await resume.promise
      await route.continue()
    },
    { times: 1 },
  )
  try {
    // A deferred module can block DOMContentLoaded even after the button is on screen.
    await Promise.all([page.waitForRequest(router), page.goto(url, { waitUntil: 'commit' })])
    await act()
  } finally {
    resume.resolve()
  }
  await page.waitForLoadState('load')
}
