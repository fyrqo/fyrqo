/**
 * The `securityHeaders()` plugin's code on the server (RFC 0031 §1): a CSP nonce per page (`cspNonce`) and change
 * reports against the build's inventory (`report`). The headers themselves are rules the build resolves, applied as
 * the config's `headers` are. Only an app with `security` set bundles it.
 */
import { applyNonce } from '#config/headers'
import { checkPage } from './inventory.ts'

/** 16 random bytes, base64: a CSP nonce. */
function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
}

/** The `securityHeaders()` plugin's code: nonces, and pages checked against the inventory. */
export const securityCode = { nonce: newNonce, applyNonce, checkPage }
