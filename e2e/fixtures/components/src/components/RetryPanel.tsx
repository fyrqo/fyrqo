import { ErrorBoundary, onMount, signal } from 'fyrqo'

/** Fails until its third attempt; `tries` is the island's own, so the server and the browser count alike. */
function Flaky(props: { tries: { n: number } }) {
  props.tries.n++
  if (props.tries.n < 3) throw new Error(`attempt ${props.tries.n}`)
  return <p class="ok">ready after {props.tries.n} attempts</p>
}

/** Finding 75: Retry after a failure in the first render, which nothing the child reads will ever change. */
export function RetryPanel() {
  const tries = { n: 0 }
  const clicks = signal(0)
  onMount(() => {
    document.getElementById('retry')?.setAttribute('data-ready', '')
  })
  return (
    <section id="retry">
      <ErrorBoundary
        fallback={(e, reset) => (
          <button
            type="button"
            class="again"
            onClick={() => {
              clicks.value++
              reset()
            }}
          >
            Retry ({e instanceof Error ? e.message : 'failed'})
          </button>
        )}
      >
        <Flaky tries={tries} />
      </ErrorBoundary>
      <output>{clicks.value}</output>
    </section>
  )
}
