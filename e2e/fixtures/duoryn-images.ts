/** An app with `<Image>`s, for `e2e/duoryn-images.test.ts`. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const picture = (name: string): Uint8Array =>
  readFileSync(join(import.meta.dir, '../../packages/fyrqo/test/cli/fixtures/images', name))

/** Options of the config. */
export const IMAGE_APPS: Readonly<Record<string, string>> = {
  'as it is': "images: { widths: [64, 320], public: ['photos/*'] }",
  'a loader, with languages':
    "images: { widths: [64, 320], loader: 'cloudflare', priorityMinWidth: 100 }, i18n: { source: 'en', locales: ['en', 'fr'], routing: 'prefix-except-source' }",
  'its own loader, and none leads':
    "images: { widths: [64, 320], densities: [1, 1.5, 3], loader: 'https://img.example/{w}/{q}?u={src}', priority: false, sizesAuto: false, sizes: '50vw' }",
}

const IMPORTS = `import { Image } from 'fyrqo/image'
import photo from '../images/photo.jpg'
import wide from '../images/lossless.webp'
import logo from '../images/logo.svg'
`
const at = (depth: number): string => IMPORTS.replaceAll("'../", `'${'../'.repeat(depth)}`)

/** The files of the app. */
export const IMAGE_FILES: Readonly<Record<string, string | Uint8Array>> = {
  'src/images/photo.jpg': picture('photo.jpg'),
  'src/images/lossless.webp': picture('lossless.webp'),
  'src/images/logo.svg': picture('logo.svg'),
  'public/photos/cover.jpg': picture('photo.jpg'),
  'src/routes/+page.tsx': `${at(1)}
export default () => <main>
  <Image src={photo} alt="A &amp; B" />
  <Image src={photo} alt="" width={40} class="small" id="one" style="color:red" />
  <Image src={photo} alt="tall" height={30} loading="eager" />
  <Image src={photo} alt="both" width={33} height={44} sizes="(min-width: 60rem) 50vw, 100vw" />
  <Image src={photo} alt="low" fetchpriority="low" />
  <Image src={wide} alt="wide" width={900} />
  <Image src={logo} alt="logo" />
  <img src={photo.src} alt={photo.format} width={photo.width} />
</main>
`,
  // The first that may lead does: the page is drawn before its layout.
  'src/routes/lead/+layout.tsx': `${at(2)}
import type { LayoutProps } from 'fyrqo'
export default ({ children }: LayoutProps) => <><header><Image src={photo} alt="top" width={900} /></header>{children}<Image src={photo} alt="end" width={900} /></>
`,
  'src/routes/lead/+page.tsx': `${at(2)}
export default () => <main><Image src={logo} alt="small" width={9} /><Image src={photo} alt="first" width={900} /><Image src={photo} alt="second" width={900} /></main>
`,
  'src/routes/lead/none/+page.tsx': 'export default () => <p>only text</p>\n',
  'src/routes/lead/asked/+page.tsx': `${at(3)}
export default () => <main><Image src={photo} alt="before" width={900} /><Image src={photo} alt="asked" priority /><Image src={photo} alt="too" fetchpriority="high" width={900} /></main>
`,
  'src/routes/waits/+page.tsx': `${at(2)}
import { ErrorBoundary, Suspense } from 'fyrqo'
export default () => <main>
  <Suspense fallback={<i>…</i>}><Image src={photo} alt="in" width={900} /><Image src={photo} alt="asks" priority /></Suspense>
  <ErrorBoundary fallback={<i>no</i>}><Image src={photo} alt="tried" width={900} /></ErrorBoundary>
  <Image src={photo} alt="after" width={900} />
</main>
`,
  'src/components/Frame.tsx': `import type { JSX } from 'fyrqo'
export const Frame = ({ title, children }: { title: string; children: JSX.Element }) => <figure>{children}<figcaption>{title}</figcaption></figure>
`,
  'src/components/Live.tsx': `import { signal } from 'fyrqo'
import { Image } from 'fyrqo/image'
import photo from '../images/photo.jpg'
export function Live({ path }: { path: string }) {
  const count = signal(0)
  return <div onClick={() => count.value++}>{count.value}<Image src={photo} alt="live" width={900} /><Image src={path} alt={path} width={900} /></div>
}
`,
  'src/routes/live/+page.tsx': `${at(2)}
import { Live } from '../../components/Live.tsx'
import { Frame } from '../../components/Frame.tsx'
export default () => <main><Live client:load path="/photos/cover.jpg" /><Frame title="f"><Image src={photo} alt="framed" width={900} /></Frame></main>
`,
  // HTML by its author's word, which looks like what the program notes for itself.
  'src/routes/raw/+page.tsx': `import { Image } from 'fyrqo/image'
export default ({ url }: { url: URL }) => <main><div innerHTML={url.searchParams.get('html') ?? '<b>1</b>'} /><Image src="/photos/cover.jpg" alt="c" width={900} /></main>
`,
  'src/routes/list/+page.tsx': `import type { PageProps } from 'fyrqo'
import { Image } from 'fyrqo/image'
interface Post { cover: string; title: string; wide?: number; look?: 'lazy' | 'eager' }
export const loader = (): { posts: Post[] } => ({ posts: [
  { cover: '/photos/cover.jpg', title: 'known', wide: 900 },
  { cover: '/photos/other one,two.jpg?a=1&b=2', title: '"<b>\\u00e9' },
  { cover: 'https://cdn.example/a%20b.png', title: '', wide: 120.5, look: 'eager' },
  { cover: '//x/y.png', title: '$& \\u2028', wide: 0, look: 'lazy' },
] })
export default ({ data }: PageProps<'/list'>) => <ul>{data.posts.map((post) => <li>
  <Image src={post.cover} alt={post.title} width={post.wide ?? 7} loading={post.look ?? 'eager'} />
  <Image src={post.cover} alt={post.title} loader="vercel" sizes="10vw" />
  <Image src={post.cover} alt={post.title} loader="netlify" width={20} height={10} />
  <Image src={post.cover} alt={post.title} loader="none" width={20} />
</li>)}</ul>
`,
}

export const IMAGE_PATHS = [
  '/',
  '/lead',
  '/lead/none',
  '/lead/asked',
  '/waits',
  '/live',
  '/list',
  '/raw',
]

/** Raw HTML that only the JavaScript can tell from the images of the page. */
export const IMAGE_LIKE = [
  '<fyrqo-image>',
  '<fyrqo-image>a<fyrqo-image-later></fyrqo-image>',
  '</fyrqo-image><fyrqo-image-later>b</fyrqo-image-later>',
  '<fyrqo-island data-c="',
].map((html) => `/raw?html=${encodeURIComponent(html)}`)
