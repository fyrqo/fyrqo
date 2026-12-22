import { renderToStringAsync } from '#server/runtime'
import './server-only.ts'

/** Render one Vite root in its own request scope. The browser hydrates that root as a whole. */
export function renderToString(
  component: () => unknown,
  options?: { timeout?: number },
): Promise<string> {
  return renderToStringAsync(
    component,
    { islands: [], resolveIsland: () => undefined, dev: false },
    options,
  )
}
