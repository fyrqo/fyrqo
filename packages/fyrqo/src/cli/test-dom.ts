/**
 * `fyrqo/test/dom`: a preload for tests that render (`bunfig.toml`: `[test] preload = ["fyrqo/test/dom"]`).
 * Registers a DOM and compiles `.tsx` as the browser build does.
 */
import './server-only.ts'
import { registerDom } from './testing/dom.ts'

await registerDom()
