/**
 * Trusted Types (RFC 0018): with `require-trusted-types-for 'script'` in the policy, the browser refuses a string
 * in an HTML sink. Fyrqo's own sinks (compiled templates, pages the router fetched from this origin) go through a
 * policy named `fyrqo`; an app's `innerHTML` prop does not, so it needs a sanitizer or a policy of its own.
 */
import { TRUSTED_TYPES_KEY } from '#config/keys'

/** The part of the `trustedTypes` global used here. */
interface Policy {
  /** Typed as a string: a `TrustedHTML` is what the sinks want, and TypeScript's DOM types don't know it yet. */
  createHTML(html: string): string
}

const plain: Policy = { createHTML: (html) => html }

/** Whether `o` has a method `k`: one guard for the global's factory and for the policy kept on the global. */
const has = <K extends string, F>(o: unknown, k: K): o is Record<K, F> =>
  typeof o === 'object' && o !== null && typeof Reflect.get(o, k) === 'function'

/** `html` as the `fyrqo` policy's `TrustedHTML`, or as it is where the browser has no Trusted Types. */
export function trustedHTML(html: string): string {
  // One policy per page, kept on the global: chunks loaded apart (router, islands, i18n) share it, since a second
  // `createPolicy('fyrqo')` is refused unless the CSP allows duplicates. With `pwa` the page's head has made it.
  let policy: unknown = Reflect.get(globalThis, TRUSTED_TYPES_KEY)
  if (!policy) {
    const tt: unknown = Reflect.get(globalThis, 'trustedTypes')
    policy = has<'createPolicy', (name: string, rules: Policy) => unknown>(tt, 'createPolicy')
      ? tt.createPolicy('fyrqo', plain)
      : plain
    Reflect.set(globalThis, TRUSTED_TYPES_KEY, policy)
  }
  return has<'createHTML', Policy['createHTML']>(policy, 'createHTML')
    ? policy.createHTML(html)
    : html
}
