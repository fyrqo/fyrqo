import type { HeadData, PageProps } from 'fyrqo'
import { onMount, signal } from 'fyrqo'
import { visits } from '../../server/server-only.ts'

export const head: HeadData = { title: 'Chart · Fyrqo' }

/** Rendered in the browser only: it reads `window` and draws on a canvas. */
export const ssr = false

export function loader() {
  return { points: [3, 7, 4, 9, 6, 11, 8], visits: visits() }
}

export default function Chart(props: PageProps<ReturnType<typeof loader>>) {
  const width = signal(window.innerWidth)
  let canvas: HTMLCanvasElement | undefined
  onMount(() => {
    const ctx = canvas?.getContext('2d')
    if (!ctx) return
    for (const [i, p] of props.data.points.entries()) ctx.fillRect(i * 20, 120 - p * 10, 16, p * 10)
  })
  return (
    <section>
      <h1>Chart</h1>
      <p class="chart-info">
        Window {width.value}px · {props.data.points.length} points · path {props.url.pathname}
      </p>
      <canvas
        ref={(el) => {
          canvas = el as HTMLCanvasElement
        }}
        width={160}
        height={120}
      />
      <button type="button" onClick={() => (width.value = window.innerWidth)}>
        Measure
      </button>
    </section>
  )
}
