import { beforePaint, media, root } from 'fyrqo/before-paint'

// Before the first paint, on every page both runtimes serve: CSS can follow `data-motion` from the first frame.
export default beforePaint(() => {
  root().dataset.motion = media('(prefers-reduced-motion: reduce)') ? 'reduce' : 'full'
})
