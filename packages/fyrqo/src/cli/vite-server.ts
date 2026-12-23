import { renderToStringAsync } from '#server/runtime'
import './server-only.ts'

/**
 * Render one Vite root in its own request scope. The browser hydrates that root as a whole: comments in the HTML tell
 * it where the text of a value starts and ends.
 */
export function renderToString(
  component: () => unknown,
  options?: { timeout?: number },
): Promise<string> {
  return renderToStringAsync(
    component,
    { islands: [], resolveIsland: () => undefined, root: true, dev: false },
    options,
  )
}
