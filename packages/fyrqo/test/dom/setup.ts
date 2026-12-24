import { GlobalRegistrator } from '@happy-dom/global-registrator'

/**
 * A DOM for tests. Every test file shares one process, so the network classes stay the
 * runtime's own: happy-dom's versions would leak into server and adapter tests.
 * FormData too: a Request does not encode happy-dom's (no content type, so `formData()` throws), and a server test
 * that ran after a DOM test failed with it. Built from a form, it reads the fields through happy-dom.
 */
if (!GlobalRegistrator.isRegistered) {
  const native = {
    Request: globalThis.Request,
    Response: globalThis.Response,
    Headers: globalThis.Headers,
    fetch: globalThis.fetch,
    ReadableStream: globalThis.ReadableStream,
    TransformStream: globalThis.TransformStream,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    Blob: globalThis.Blob,
    File: globalThis.File,
    FormData: globalThis.FormData,
  }
  GlobalRegistrator.register({ url: 'http://localhost/page?x=1' })
  const DomFormData = globalThis.FormData
  /** The runtime's FormData, filled from a happy-dom form (`new FormData(form, submitter)`) when given one. */
  class FormData extends native.FormData {
    constructor(form?: HTMLFormElement, submitter?: HTMLElement | null) {
      super()
      if (form)
        for (const [name, value] of new DomFormData(form, submitter))
          this.append(name, typeof value === 'string' ? value : new File([], value.name))
    }
  }
  Object.assign(globalThis, native, { FormData })
  /**
   * The nodes leave their old place before the new one is looked up, as the standard says. happy-dom changes the order
   * of nodes that are in the right place already.
   */
  const together = (nodes: (Node | string)[]): DocumentFragment => {
    const all = document.createDocumentFragment()
    all.append(...nodes)
    return all
  }
  for (const { prototype } of [Element, CharacterData]) {
    const { after } = prototype
    prototype.after = function (...nodes) {
      after.call(this, together(nodes))
    }
  }
  const { prepend } = Element.prototype
  Element.prototype.prepend = function (...nodes) {
    prepend.call(this, together(nodes))
  }
}
