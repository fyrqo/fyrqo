/** An app with `+loading` pages, for `e2e/duoryn-loading.test.ts`. */

const page = (code: string): string => `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
${code}
`

/** The files of the app. */
export const LOADING_FILES: Readonly<Record<string, string>> = {
  'src/routes/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
export default ({ children }: LayoutProps) => <div class="all">{children}</div>
`,
  'src/routes/+loading.tsx': `export default () => <p>Loading…</p>
`,
  'src/routes/+page.tsx': `export default () => <h1>Nothing to wait for</h1>
`,
  'src/routes/data/+page.tsx': page(`const slow = async (n: number) => ({ n })
export const loader = async ({ url }: RequestContext) => await slow(Number(url.searchParams.get('n') ?? 1))
export const head = { title: 'Data' }
export default ({ data }: PageProps<'/data'>) => <h1>{data.n > 1 ? <b>{data.n}</b> : 'one'}</h1>`),
  'src/routes/near/+loading.tsx': `export default () => <i>Nearer</i>
`,
  'src/routes/near/[id]/+page.tsx': page(
    `export default ({ params }: PageProps<'/near/[id]'>) => <h1>{params.id}</h1>`,
  ),
  // Its HTML goes out in two parts, with the loading page first.
  'src/routes/waits/+page.tsx': `const later = async (n: number) => n
export default async () => {
  const n = await later(3)
  return <h1>{n}</h1>
}
`,
  'src/routes/inner/+page.tsx': `const later = async (n: number) => n
const Late = async ({ n }: { n: number }) => {
  const found = await later(n)
  return <b>{found}</b>
}
export default () => <h1><Late n={4} /></h1>
`,
}

/** The same app without `+loading`, whose pages have regions of their own. */
export const REGION_FILES: Readonly<Record<string, string>> = {
  'src/routes/+layout.tsx': `import { ErrorBoundary, type LayoutProps } from 'fyrqo'
export default ({ children }: LayoutProps) => <main><ErrorBoundary fallback={<p>Broken</p>}>{children}</ErrorBoundary> end</main>
`,
  'src/routes/+page.tsx': page(`import { ErrorBoundary, Suspense } from 'fyrqo'
const Row = ({ n }: { n: number }) => {
  if (n > 8) throw new Error('too many')
  return <li>{n}</li>
}
export const loader = ({ url }: RequestContext) => ({ n: Number(url.searchParams.get('n') ?? 1) })
export default ({ data }: PageProps<'/'>) => (
  <>
    <Suspense fallback={<i>…</i>}>a <b>{data.n}</b></Suspense>
    <ErrorBoundary fallback={(e) => <p>Failed: {e.message}</p>}><ul><Row n={data.n} /></ul></ErrorBoundary>
    <Suspense>{data.n > 1 && <Suspense fallback="…">{'<' + data.n}</Suspense>}</Suspense>text
    <ErrorBoundary fallback="none">{data.n}{data.n}</ErrorBoundary>
  </>
)`),
  'src/routes/waits/+page.tsx': `import { Suspense } from 'fyrqo'
const later = async (n: number) => n
const Late = async ({ n }: { n: number }) => {
  const found = await later(n)
  return <b>{found}</b>
}
export default () => <Suspense fallback={<i>…</i>}><Late n={4} /></Suspense>
`,
  // Nothing is shown instead of it, so the page waits as a whole.
  'src/routes/whole/+page.tsx': `const later = async (n: number) => n
const Late = async ({ n }: { n: number }) => {
  const found = await later(n)
  return <b>{found}</b>
}
export default () => <Late n={5} />
`,
}

export const REGION_PATHS = ['/', '/?n=2', '/?n=9', '/waits', '/whole']

export const LOADING_PATHS = [
  '/',
  '/data',
  '/data?n=2',
  '/near/7',
  '/near/%3Cb%3E',
  '/waits',
  '/inner',
]
