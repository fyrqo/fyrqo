import { beforePaint, ready, root, set, store } from 'fyrqo/before-paint'

// The e2e's before-paint module: the saved mode on `<html>`, a value for the runtime, and a mark once parsed.
export default beforePaint(() => {
  const mode = store('e2e-prefs')?.mode
  root().dataset.mode = typeof mode === 'string' ? mode : 'light'
  set('e2e-mode', mode ?? null)
  ready(() => {
    root().dataset.parsed = String(document.body !== null)
  })
})
