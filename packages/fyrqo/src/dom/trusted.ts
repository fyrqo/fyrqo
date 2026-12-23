/**
 * Trusted Types (RFC 0018): with `require-trusted-types-for 'script'` in the policy, the browser refuses a string
 * in an HTML sink. Fyrqo's own sinks (compiled templates, pages the router fetched from this origin) go through a
 * policy named `fyrqo`; an app's `innerHTML` prop does not, so it needs a sanitizer or a policy of its own.
 */
import { TRUSTED_TYPES_KEY } from '#config/keys'

/** The parts of the `trustedTypes` global used here. */
interface Policy {
  /** Typed as a string: a `TrustedHTML` is what the sinks want, and TypeScript's DOM types don't know it yet. */
  createHTML(html: string): string
}
interface Factory {
  createPolicy(name: string, rules: Policy): Policy
}

const plain: Policy = { createHTML: (html) => html }

/** `html` as the `fyrqo` policy's `TrustedHTML`, or as it is where the browser has no Trusted Types. */
export function trustedHTML(html: string): string {
  // One policy per page, kept on the global: chunks loaded apart (router, islands, i18n) share it, since a second
  // `createPolicy('fyrqo')` is refused unless the CSP allows duplicates. With `pwa` the page's head has made it.
  const factory: Factory | undefined = Reflect.get(globalThis, 'trustedTypes')
  const policy: Policy =
    Reflect.get(globalThis, TRUSTED_TYPES_KEY) ?? factory?.createPolicy('fyrqo', plain) ?? plain
  Reflect.set(globalThis, TRUSTED_TYPES_KEY, policy)
  return policy.createHTML(html)
}

/** `html` as a document of its own: nothing in it runs or loads. */
export const parsePage = (html: string): Document =>
  new DOMParser().parseFromString(trustedHTML(html), 'text/html')
