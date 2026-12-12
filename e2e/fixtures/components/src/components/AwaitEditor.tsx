import { Await, onMount, signal } from 'fyrqo'

interface Rec {
  id: string
}

/**
 * Finding 76: a standalone `<Await>` editing the record of the latest request. Each button asks for a record or
 * answers a request; the form notes how many times it rendered.
 */
export function AwaitEditor() {
  const request = signal<Promise<Rec> | Rec>({ id: 'none' })
  const answer: Record<string, (outcome: Rec | Error) => void> = {}
  let renders = 0
  const ask = (id: string): void => {
    request.value = new Promise<Rec>((resolve, reject) => {
      answer[id] = (outcome) => (outcome instanceof Error ? reject(outcome) : resolve(outcome))
    })
  }
  onMount(() => {
    document.getElementById('await')?.setAttribute('data-ready', '')
  })
  return (
    <section id="await">
      <Await
        value={request.value}
        fallback={<p class="wait">Loading the record…</p>}
        error={(e) => <p class="failed">{e instanceof Error ? e.message : 'failed'}</p>}
      >
        {(rec) => (
          <form data-renders={String(++renders)}>
            <h2>{rec.id}</h2>
            <input class="draft" aria-label="Draft" />
          </form>
        )}
      </Await>
      <button type="button" class="ask-a" onClick={() => ask('A')}>
        Ask for A
      </button>
      <button type="button" class="ask-b" onClick={() => ask('B')}>
        Ask for B
      </button>
      <button type="button" class="answer-a" onClick={() => answer.A?.({ id: 'A' })}>
        Answer A
      </button>
      <button type="button" class="fail-a" onClick={() => answer.A?.(new Error('A failed'))}>
        Fail A
      </button>
      <button type="button" class="answer-b" onClick={() => answer.B?.({ id: 'B' })}>
        Answer B
      </button>
    </section>
  )
}
