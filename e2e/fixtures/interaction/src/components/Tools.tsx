import { onCleanup, onMount, signal } from 'fyrqo'

/** A cheap shell shared by two launchers. The heavy feature only starts on activation. */
export function Tools() {
  const status = signal('Ready')
  let generation = 0
  let pending: Promise<typeof import('./editor.ts')> | undefined
  function close() {
    generation++
    status.value = 'Ready'
  }
  onCleanup(close)
  onMount(() => document.getElementById('tools')?.setAttribute('data-ready', ''))
  async function open() {
    const request = ++generation
    status.value = 'Loading'
    try {
      pending ??= import('./editor.ts')
      const editor = await pending
      if (request !== generation) return
      status.value = 'Ready'
      editor.show()
    } catch {
      pending = undefined
      if (request === generation) status.value = 'Try again'
    }
  }
  return (
    <section id="tools">
      <button type="button" onClick={open}>
        Edit
      </button>
      <button type="button" onClick={open}>
        Edit selection
      </button>
      <button type="button" onClick={close}>
        Cancel
      </button>
      <output>{status.value}</output>
    </section>
  )
}
