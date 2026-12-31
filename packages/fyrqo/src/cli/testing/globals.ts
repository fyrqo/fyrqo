/**
 * The globals of a test process with a DOM. The classes that a request and its answer are made of stay the runtime's:
 * server code runs in the same process, and a `Request` of Bun has no use for the form or the file of another library.
 * So does `WebSocket`: the DOM's names its page as the origin, and a server that the test has started refuses that.
 * And the timers: a server's code asks theirs not to hold the process (`unref()`), which those of a page do not know.
 */

/** What stays the runtime's. */
const RUNTIMES = [
  'Request',
  'Response',
  'Headers',
  'fetch',
  'URL',
  'URLSearchParams',
  'AbortController',
  'AbortSignal',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'WebSocket',
  'Blob',
  'File',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'queueMicrotask',
] as const

const READS = ['readAsArrayBuffer', 'readAsBinaryString', 'readAsDataURL', 'readAsText'] as const

/** Whether a value is of a class, whatever the class itself says. */
const OWN = Function.prototype[Symbol.hasInstance]

/** Runs `register`, which puts a DOM into the globals, and connects its forms and files with those of the runtime. */
export function withDom(register: () => void): void {
  const native = RUNTIMES.map((name) => [name, Reflect.get(globalThis, name)] as const)
  const { Blob, File, FormData: OwnForm } = globalThis
  register()
  const { Blob: DomBlob, File: DomFile, FormData: DomForm } = globalThis
  for (const [name, value] of native) Reflect.set(globalThis, name, value)

  /** The runtime's FormData, filled from a form of the DOM (`new FormData(form, submitter)`) when given one. */
  class FormData extends OwnForm {
    constructor(form?: HTMLFormElement, submitter?: HTMLElement | null) {
      super()
      if (!form) return
      // The DOM makes a file of its own only for an input without one: it is empty.
      for (const [name, value] of new DomForm(form, submitter))
        if (typeof value === 'string') this.append(name, value)
        else
          this.append(name, OWN.call(File, value) ? value : new File([], '', { type: value.type }))
    }
  }
  globalThis.FormData = FormData

  // A file input, a drop and a reader take the runtime's files.
  for (const [dom, own] of [
    [DomBlob, Blob],
    [DomFile, File],
  ])
    Object.defineProperty(dom, Symbol.hasInstance, {
      value: (it: unknown) => OWN.call(dom, it) || OWN.call(own, it),
    })
  const reader = globalThis.FileReader.prototype
  for (const name of READS) {
    const read = reader[name]
    reader[name] = function (this: FileReader, blob: Blob, encoding?: string): void {
      const { type } = blob
      const own = (bytes: ArrayBuffer): void =>
        read.call(this, new DomBlob([bytes], { type }), encoding)
      if (OWN.call(Blob, blob)) void blob.arrayBuffer().then(own)
      else read.call(this, blob, encoding)
    }
  }
}
