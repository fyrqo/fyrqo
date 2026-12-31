/**
 * The Content-Security-Policy of the build, tried in dev: `fyrqo dev` sends it as `Content-Security-Policy-Report-Only`,
 * so nothing is blocked, and the page says what the build would refuse.
 */

/** The name of the window event that a refusal becomes, and of the list of those before anybody listened. */
export const REFUSED = 'fyrqo:refused'

/**
 * Sent as source to the dev page, before the scripts of its islands. Each refusal goes to the console once. Code that
 * will not run in the build (`innerHTML` without a policy, `eval`, an inline script) also opens the overlay. An address
 * does not: in dev the API may run on another one.
 */
export function watchPolicy(event: string) {
  const seen = new Set<string>()
  const waiting: [string, string][] = []
  Reflect.set(globalThis, Symbol.for(event), waiting)
  document.addEventListener('securitypolicyviolation', (e) => {
    const { disposition, effectiveDirective, blockedURI, sample } = e
    const source = e.sourceFile ?? ''
    // What a browser extension does, and what Fyrqo's own scripts in the page of a dev server do.
    const own = !source || source.startsWith(location.origin)
    if (disposition !== 'report' || !own) return
    const types = effectiveDirective.includes('trusted-types')
    const file = source.replace(location.origin, '')
    if (types && (file.startsWith('/__fyrqo/') || !/\.\w+(?:[?#].*)?$/.test(file))) return
    const at = file ? `${file}:${e.lineNumber}:${e.columnNumber}` : ''
    const id = [effectiveDirective, blockedURI, at].join(' ')
    if (seen.has(id)) return
    seen.add(id)
    const what = types
      ? `${sample ? `\`${sample.split('|')[0]}\`` : 'HTML from a string'} needs a Trusted Types policy (${effectiveDirective})`
      : `${blockedURI || 'This'} is not in \`${effectiveDirective}\``
    const message = `The Content-Security-Policy of your build refuses this: ${what}.`
    console.warn(`[fyrqo] ${message}${at ? `\n    at ${at}` : ''}`)
    if (!types && !['inline', 'eval', 'wasm-eval'].includes(blockedURI)) return
    const refusal: [string, string] = [message, at && `    at ${location.origin}${at}`]
    if (!dispatchEvent(new CustomEvent(event, { detail: refusal, cancelable: true }))) return
    waiting.push(refusal)
  })
}
