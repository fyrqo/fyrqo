/**
 * `fyrqo/plugins`: Fyrqo's built-in plugins (RFC 0031 §1), listed in `plugins` of `fyrqo.config.ts`. Each one's
 * code is in the server bundle and the Rust binary only when it is listed.
 *
 *   import { cors, etag, securityHeaders } from 'fyrqo/plugins'
 *   export default defineConfig({ plugins: [cors({ origins: ['https://app.example.com'] }), etag()] })
 */
export type { BuiltinPlugin, CachePluginOptions } from '#server/builtin-plugins'
export {
  cache,
  compression,
  cors,
  etag,
  rateLimit,
  securityHeaders,
} from '#server/builtin-plugins'
