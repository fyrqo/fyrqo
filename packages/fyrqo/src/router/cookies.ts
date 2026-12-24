/** Cookies as a request has them. */

/** Options of a cookie set with `ctx.cookies.set`. */
export interface CookieOptions {
  /** Seconds until it expires. Without it (and `expires`), it lasts as long as the browser session. */
  maxAge?: number
  expires?: Date
  /** Default `/`. */
  path?: string
  domain?: string
  /** Default `true`. Browsers accept `Secure` cookies on `http://localhost` too. */
  secure?: boolean
  /** Default `true`: scripts can't read it. */
  httpOnly?: boolean
  /** Default `'lax'`. `'none'` needs `secure`. */
  sameSite?: 'strict' | 'lax' | 'none'
  partitioned?: boolean
  priority?: 'low' | 'medium' | 'high'
}

/** `ctx.cookies`: the request's cookies, and the ones the response sets. */
export interface Cookies {
  /** A cookie the request sent, decoded. */
  get(name: string): string | undefined
  /** Every cookie the request sent. */
  getAll(): Record<string, string>
  /** Sets a cookie on the response: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` unless an option says otherwise. */
  set(name: string, value: string, options?: CookieOptions): void
  /** Expires a cookie in the browser. `path` and `domain` must be the ones it was set with. */
  delete(name: string, options?: Pick<CookieOptions, 'path' | 'domain'>): void
}
