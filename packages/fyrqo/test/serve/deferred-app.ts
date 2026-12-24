/** The app of `deferred.test.ts`: pages whose loaders hand out promises that fail. */
import { Await, Suspense } from '#core'
import type { LayoutModule, PageModule, RequestContext, RouteDef } from '#router'
import { createHandler, defer, notFound, redirect } from '../../src/server/index.ts'
import { c, esc, SSRNode } from '../../src/server/runtime.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const fails = async (ms: number, what: string): Promise<string> => {
  await sleep(ms)
  throw new Error(what)
}
const html = (...parts: unknown[]): never =>
  new SSRNode(
    parts.map((part) => (typeof part === 'string' ? part : esc(part))).join(''),
  ) as unknown as never

/** `<Suspense fallback="Loading"><Await value={value()}>…</Await></Suspense>` */
const region = (value: () => unknown, error?: (e: unknown) => never): unknown =>
  c(Suspense, {
    fallback: html('Loading'),
    get children() {
      return c(Await, {
        get value() {
          return value()
        },
        children: (v: unknown) => html(`<p>${String(v)}</p>`),
        ...(error ? { error } : {}),
      } as never) as never
    },
  } as never)

/** The other visitors are answered after the last page. */
let end = (): void => {}
const ended = new Promise<void>((resolve) => {
  end = resolve
})
const endpoint = (id: string, GET: () => Response | Promise<Response>): RouteDef => ({
  id,
  pattern: id,
  layouts: [],
  endpoint: { GET },
})

type Data = { stats?: Promise<unknown>; rows?: { price: Promise<unknown> }[] }
const stats = ({ data }: { data: Data }): never => html(region(() => data.stats))

const page = (
  id: string,
  loader: (ctx: RequestContext) => unknown,
  view: (props: { data: Data }) => never = stats,
  more: Partial<PageModule> = {},
  layout?: LayoutModule['loader'],
): RouteDef => ({
  id,
  pattern: id,
  layouts: [
    {
      default: ({ children }) => html('<main>', children, '</main>'),
      ...(layout ? { loader: layout } : {}),
    } as LayoutModule,
  ],
  page: { loader, default: view as never, ...more } as PageModule,
})

export const app = createHandler({
  manifest: { islands: {}, loader: '' },
  hooks: {
    handleError: ({ error, where }) =>
      console.log(`heard: ${where} ${error instanceof Error ? error.message : String(error)};`),
  },
  routes: [
    endpoint('/visitor', async () => {
      console.log('visitor came')
      await ended
      return new Response('served')
    }),
    endpoint('/end', () => {
      end()
      return new Response()
    }),
    page('/early', async () => {
      const early = defer(fails(5, 'early'))
      await sleep(40)
      return { stats: early }
    }),
    page('/missing', () => {
      defer(fails(30, 'missing'))
      throw notFound()
    }),
    page(
      '/not-shown',
      () => ({ stats: defer(fails(5, 'not-shown')) }),
      () => html('<p>Nothing</p>'),
    ),
    page(
      '/redirected',
      () => ({ stats: defer(fails(30, 'redirected')) }),
      stats,
      {},
      async () => {
        await sleep(5)
        throw redirect('/login')
      },
    ),
    page(
      '/late',
      async () => {
        await sleep(20)
        return { stats: defer(fails(5, 'late')) }
      },
      stats,
      {},
      async () => {
        throw redirect('/login')
      },
    ),
    // Without `defer`, while the layout's loader still runs.
    page(
      '/plain',
      () => ({ rows: [{ price: fails(5, 'plain') }] }),
      ({ data }) => html(region(() => data.rows?.[0]?.price)),
      {},
      () => sleep(40),
    ),
    // Handed to `<Await>` as it renders: made again each time the region renders.
    page(
      '/inline',
      () => ({}),
      () =>
        html(
          region(
            () => fails(5, 'inline'),
            () => html('Sorry'),
          ),
        ),
    ),
    page(
      '/shown',
      () => ({ stats: defer(fails(5, 'shown')) }),
      ({ data }) =>
        html(
          region(
            () => data.stats,
            (e) => html(`Sorry: ${e instanceof Error ? e.message : ''}`),
          ),
        ),
    ),
    page('/awaited', async () => {
      const value = defer(fails(5, 'awaited'))
      await sleep(20)
      return { stats: Promise.resolve(await value) }
    }),
    page('/posted', () => ({}), stats, {
      action: () => {
        defer(fails(20, 'posted'))
        return redirect('/done')
      },
    }),
    // A loader that throws before it returns a promise, while another one runs and fails later.
    page(
      '/thrown',
      () => {
        throw redirect('/login')
      },
      stats,
      {},
      () => fails(20, 'thrown'),
    ),
  ],
})
