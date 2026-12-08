import { signal } from 'fyrqo'

/** An island that renders on the server but throws when it mounts in the browser. */
export function Broken() {
  const n = signal(0)
  if (typeof window !== 'undefined') throw new Error('island mount failed')
  return (
    <div class="broken">
      <a href="/counter">Still a working link</a>
      <button type="button" onClick={() => n.value++}>
        {n.value}
      </button>
    </div>
  )
}
