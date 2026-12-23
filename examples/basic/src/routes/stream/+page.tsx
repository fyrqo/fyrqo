import { Await, ErrorBoundary, type HeadData, Suspense } from 'fyrqo'
import { defer, type RequestContext, sleep } from 'fyrqo/server'
import { Counter } from '../../components/Counter.tsx'

export const head: HeadData = {
  title: 'Streaming · Fyrqo',
  description: 'The page arrives at once; slow data streams in when it is ready.',
}

/** A slow service that fails. */
async function recommendations(ms: number): Promise<string[]> {
  await sleep(ms)
  throw new Error('The recommendations service is down')
}

export function loader(ctx: RequestContext) {
  const slow = Number(ctx.url.searchParams.get('slow') ?? 600)
  return {
    // Awaited: part of the first byte.
    title: 'Live report',
    // Deferred: the page doesn't wait for these.
    stats: defer(sleep(slow, { visits: 1284, sales: 37 })),
    comments: defer(sleep(slow * 2, ['Fast first paint!', 'Streams in order of arrival.'])),
    failing: defer(recommendations(slow)),
    offers: defer(recommendations(slow * 3)),
  }
}

export default function StreamPage(props: { data: ReturnType<typeof loader> }) {
  return (
    <>
      <h1>{props.data.title}</h1>
      <p class="intro">This paragraph was sent in the first chunk.</p>
      <Suspense fallback={<p class="loading stats-loading">Loading stats…</p>}>
        <Await value={props.data.stats}>
          {(stats) => (
            <section class="stats">
              <p>
                {stats.visits} visits, {stats.sales} sales
              </p>
              {/* An island inside streamed content wakes up like any other. */}
              <Counter start={stats.sales} />
            </section>
          )}
        </Await>
      </Suspense>
      <Await value={props.data.comments} fallback={<p class="loading">Loading comments…</p>}>
        {(comments) => (
          <ul class="comments">
            {comments.map((c) => (
              <li>{c}</li>
            ))}
          </ul>
        )}
      </Await>
      <Await
        value={props.data.failing}
        fallback={<p class="loading">Loading recommendations…</p>}
        error={(e) => <p class="failed">{(e as Error).message}</p>}
      >
        {() => <p>never</p>}
      </Await>
      {/* The boundary around a region also catches what fails after the page was sent. */}
      <ErrorBoundary fallback={(e) => <p class="offers">No offers: {(e as Error).message}</p>}>
        <Suspense fallback={<p class="loading">Loading offers…</p>}>
          <Await value={props.data.offers}>{() => <p>never</p>}</Await>
        </Suspense>
      </ErrorBoundary>
    </>
  )
}
