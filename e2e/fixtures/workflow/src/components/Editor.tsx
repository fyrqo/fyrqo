import { onCleanup, onMount, signal } from 'fyrqo'
import { beforeNavigate } from 'fyrqo/navigation'

/**
 * An editor whose draft lives in a signal. Leaving asks first: the test sets `data-guard` on `<html>` to the
 * milliseconds the question takes, and the answer is then no. `data-mounts` counts how often it was mounted,
 * `data-disposals` how often it was disposed.
 */
export function Editor(props: { saved: string }) {
  const draft = signal(props.saved)
  onMount(() => {
    const root = document.documentElement
    root.dataset.mounts = String(Number(root.dataset.mounts ?? 0) + 1)
  })
  onCleanup(() => {
    const root = document.documentElement
    root.dataset.disposals = String(Number(root.dataset.disposals ?? 0) + 1)
  })
  beforeNavigate(async () => {
    const wait = Number(document.documentElement.dataset.guard ?? 0)
    if (!wait) return true
    await new Promise((resolve) => setTimeout(resolve, wait))
    return false
  })
  return (
    <p class="editor">
      <input
        aria-label="Draft"
        value={draft.value}
        onInput={(e) => {
          draft.value = e.currentTarget.value
        }}
      />
      <output>{draft.value}</output>
    </p>
  )
}
