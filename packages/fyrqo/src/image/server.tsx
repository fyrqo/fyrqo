/**
 * `<Image>` as a server in Duoryn has it: this file is compiled with the app. `image.tsx` is the one of the other
 * runtimes, and both draw what `markup.ts` works out.
 */
import type { JSX } from '#core'
import type { ImageSource } from '#spec'
import { drawn, type ImageLook, isUrgent, knownSource, mayLead, sizeOf } from './markup.ts'
import { IMAGES } from './options.ts'

/** An image by its `path`, or by its `source` when the build knows it. */
interface Props extends ImageLook {
  path: string
  source?: ImageSource | undefined
}

function Picture({
  props,
  source,
  high,
}: {
  props: Props
  source: ImageSource | undefined
  high: boolean
}): JSX.Element {
  const { sources, src, srcset, sizes, width, height } = drawn(
    props.path,
    source,
    props,
    IMAGES,
    high,
  )
  const eager = props.loading === 'eager'
  const img = (
    <img
      src={src}
      srcset={srcset}
      sizes={sizes}
      width={width}
      height={height}
      alt={props.alt}
      id={props.id}
      class={props.class}
      style={props.style}
      loading={high ? undefined : eager ? 'eager' : 'lazy'}
      decoding={high || eager ? undefined : 'async'}
      fetchpriority={high ? 'high' : props.fetchpriority === 'low' ? 'low' : undefined}
    />
  )
  if (sources.length === 0) return img
  return (
    <picture>
      {sources.map((one) => (
        <source type={one.type} srcset={one.srcset} sizes={one.sizes} />
      ))}
      {img}
    </picture>
  )
}

/**
 * The first image of a page that may lead has the priority. Which one that is shows when the page is there: until then
 * one that may stands in the page both ways (`firstImage` in `images.duo`).
 */
export function Image(props: Props): JSX.Element {
  const source = knownSource(props.path, props.source, IMAGES)
  if (isUrgent(props))
    return (
      <fyrqo-image>
        <Picture props={props} source={source} high />
      </fyrqo-image>
    )
  if (!mayLead(props, sizeOf(props, source).width, IMAGES))
    return <Picture props={props} source={source} high={false} />
  return (
    <fyrqo-image>
      <Picture props={props} source={source} high />
      <fyrqo-image-later>
        <Picture props={props} source={source} high={false} />
      </fyrqo-image-later>
    </fyrqo-image>
  )
}
