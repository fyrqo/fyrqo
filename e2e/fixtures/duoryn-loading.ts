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

export const LOADING_PATHS = [
  '/',
  '/data',
  '/data?n=2',
  '/near/7',
  '/near/%3Cb%3E',
  '/waits',
  '/inner',
]
