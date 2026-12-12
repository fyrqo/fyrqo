import { computed, type JSX, SSR_HOOKS } from '#core'
import { type ImageProps, imageMarkup, imageOptions, pictureInner } from './index.ts'

/** Every attribute the `<img>` of an `<Image>` can have: a change of record may add or drop any of them. */
const ATTRS = [
  'src',
  'srcset',
  'sizes',
  'width',
  'height',
  'alt',
  'id',
  'class',
  'style',
  'fetchpriority',
  'loading',
  'decoding',
]

/**
 * A responsive image: `<picture>` with AVIF/WebP sources, `srcset`, `sizes`, `width`/`height`,
 * lazy loading, and `fetchpriority="high"` on the document's LCP image.
 */
export function Image(props: ImageProps): JSX.Element {
  // The server renderer sets `SSR_HOOKS.image` outside islands and Suspense regions. It is read here, where the
  // image is in the page's order, and the first markup is computed here too: the automatic priority goes to the
  // first image that qualifies, as before. In the browser it is unset.
  const state = SSR_HOOKS.image
  // The markup follows the props, as a native `<img>` does: another record's `src` and `alt` update the same
  // element, and only a change between a plain and a responsive image replaces it.
  const m = computed(() => imageMarkup(props, imageOptions(), state))
  const picture = computed(() => m.value.sources.length > 0)
  // The first markup's attributes in its order (what the server writes), then the others, absent until set.
  const img: Record<string, () => string | number | undefined> = {}
  for (const name of new Set([...Object.keys(m.value.img), ...ATTRS]))
    img[name] = () => m.value.img[name]
  // biome-ignore lint/a11y/useAltText: `img` always has `alt` (from the props, '' when decorative).
  return () => (picture.value ? <picture innerHTML={pictureInner(m.value)} /> : <img {...img} />)
}
