import { GlobalRegistrator } from '@happy-dom/global-registrator'

/**
 * A DOM for tests. Every test file shares one process, so the network classes stay the
 * runtime's own (except DOM-bound FormData): happy-dom's versions would leak into server and adapter tests.
 */
if (!GlobalRegistrator.isRegistered) {
  const native = {
    Request: globalThis.Request,
    Response: globalThis.Response,
    Headers: globalThis.Headers,
    fetch: globalThis.fetch,
    ReadableStream: globalThis.ReadableStream,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
  }
  GlobalRegistrator.register({ url: 'http://localhost/page?x=1' })
  Object.assign(globalThis, native)
}
