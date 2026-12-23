import { NAVIGATION_KEY } from './keys.ts'

/**
 * Lets go of the pages that client navigation fetched ahead: they show what was there before a change. Call it when a
 * request of your own changed something. A posted form, the typed client, `mutation()` and `refresh()` do it by
 * themselves. In document mode the browser holds such pages: the answer of the server to the change lets them go.
 */
export function dropPrefetched(): void {
  const router: { drop?: () => void } | undefined = Reflect.get(globalThis, NAVIGATION_KEY)
  router?.drop?.()
}
