// Type tests of `fyrqo/image` (RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type { JSX } from 'fyrqo'
import {
  DEFAULT_IMAGE_OPTIONS,
  Image,
  type ImageLoader,
  type ImageMarkup,
  type ImageOptions,
  type ImageProps,
  type ImageSource,
  type ImageSourceTag,
  imageHtml,
  imageMarkup,
  imageOptions,
  imgTag,
  loaderUrl,
  type PriorityState,
  pictureInner,
  renderImage,
} from 'fyrqo/image'

// <Image>: a source and an alt text are required.
expectTypeOf(Image).toEqualTypeOf<(props: ImageProps) => JSX.Element>()
expectTypeOf<ImageProps['src']>().toEqualTypeOf<ImageSource | string>()
expectTypeOf<ImageProps['alt']>().toEqualTypeOf<string>()
expectTypeOf<ImageProps['loading']>().toEqualTypeOf<'lazy' | 'eager' | undefined>()
export const photo = <Image src="/a.jpg" alt="A cat" width={400} />
// @ts-expect-error an image describes itself, or says it is decorative with ''
export const noAlt = <Image src="/a.jpg" />
// @ts-expect-error the width is a number
export const textWidth = <Image src="/a.jpg" alt="" width="400" />

// What the build gives an imported image.
expectTypeOf<ImageSource>().toEqualTypeOf<{
  src: string
  width: number
  height: number
  format: 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'svg'
  files?: Record<string, Record<string, string>>
}>()

// The loaders: three names, or a URL template (any other string).
expectTypeOf<ImageLoader>().toExtend<string>()
expectTypeOf<'vercel'>().toExtend<ImageLoader>()
expectTypeOf<'https://cdn.example.com/{src}?w={w}'>().toExtend<ImageLoader>()
expectTypeOf(loaderUrl).toEqualTypeOf<
  (loader: ImageLoader, src: string, w: number, q: number) => string
>()

// The options, with their defaults.
expectTypeOf(DEFAULT_IMAGE_OPTIONS).toEqualTypeOf<ImageOptions>()
expectTypeOf(imageOptions).toEqualTypeOf<() => ImageOptions>()
expectTypeOf<ImageOptions>().toExtend<{
  widths: number[]
  densities: number[]
  sizes: string
  loader: string
}>()

// The markup both runtimes write: a pure function of props, options and the priority state.
expectTypeOf(imageMarkup).toEqualTypeOf<
  (props: ImageProps, options?: ImageOptions, state?: PriorityState) => ImageMarkup
>()
expectTypeOf(renderImage).returns.toBeString()
expectTypeOf(renderImage).parameters.toEqualTypeOf<Parameters<typeof imageMarkup>>()
expectTypeOf<PriorityState>().toEqualTypeOf<{ auto: boolean }>()
expectTypeOf<ImageMarkup>().toEqualTypeOf<{
  sources: ImageSourceTag[]
  img: Record<string, string | number>
}>()
expectTypeOf<ImageSourceTag>().toEqualTypeOf<{
  type: string
  srcset: string
  sizes?: string | undefined
}>()
expectTypeOf(imgTag).toEqualTypeOf<(img: ImageMarkup['img']) => string>()
expectTypeOf(pictureInner).toEqualTypeOf<(m: ImageMarkup) => string>()
expectTypeOf(imageHtml).toEqualTypeOf<(m: ImageMarkup) => string>()
// @ts-expect-error props need an alt text
renderImage({ src: '/a.jpg' })
