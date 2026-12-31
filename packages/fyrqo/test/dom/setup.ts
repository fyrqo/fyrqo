import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { withDom } from '../../src/cli/testing/globals.ts'

const { setTimeout, setInterval, setImmediate, clearTimeout, queueMicrotask } = globalThis
/** The timers of the runtime, from before there was a DOM. */
export const TIMERS = { setTimeout, setInterval, setImmediate, clearTimeout, queueMicrotask }

/** A DOM for tests, as `fyrqo/test/dom` gives it to those of an app. Every test file shares one process. */
if (!GlobalRegistrator.isRegistered) {
  withDom(() => GlobalRegistrator.register({ url: 'http://localhost/page?x=1' }))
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
