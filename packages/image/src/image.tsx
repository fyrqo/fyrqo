import { type JSX, SSR_HOOKS } from '@fyrqo/core'
import { type ImageProps, imageMarkup, imageOptions, pictureInner } from './index.ts'

/**
 * A responsive image: `<picture>` with AVIF/WebP sources, `srcset`, `sizes`, `width`/`height`,
 * lazy loading, and `fetchpriority="high"` on the document's LCP image.
 */
export function Image(props: ImageProps): JSX.Element {
  // The server renderer sets `SSR_HOOKS.image` outside islands and Suspense regions.
  const m = imageMarkup(props, imageOptions(), SSR_HOOKS.image)
  // biome-ignore lint/a11y/useAltText: `m.img` always has `alt` (from the props, '' when decorative).
  return m.sources.length > 0 ? <picture innerHTML={pictureInner(m)} /> : <img {...m.img} />
}
