# @fyrqo/image

Responsive images for [Fyrqo](https://fyrqo.com), also available as `fyrqo/image`. Import an image and render it with `<Image>`: the build encodes it as AVIF, WebP and its own format at several widths, and the page gets a `<picture>` with `srcset`, `sizes`, `width`/`height` (no layout shift), lazy loading, and `fetchpriority="high"` on the page's main image.

```tsx
import { Image } from 'fyrqo/image'
import hero from './hero.jpg'

<Image src={hero} alt="A fjord at dawn" sizes="(min-width: 60rem) 50vw, 100vw" />
```

The component has no dependencies and ships no JavaScript unless an island renders it. The codecs run at build time only, in the `fyrqo` CLI. The Rust runtime renders the same markup, byte for byte; shared fixtures check it.

Docs: https://fyrqo.com/docs/images
