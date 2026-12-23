import { Await, type PageProps, Suspense } from 'fyrqo'
import { defer, type RequestContext, sleep } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { Basket } from '../../components/Basket.tsx'
import { basketStore } from '../../stores/basket.ts'
import { seenStore } from '../../stores/seen.ts'

/** Slow: by then the first part of the page is out, and other visitors have come. */
async function orders(guest: string) {
  await sleep(40)
  return `Orders of ${guest}`
}

export async function loader(ctx: RequestContext) {
  const guest = String(ctx.session.get('guest'))
  const late = defer(orders(guest))
  const seen = useStore(seenStore)
  const basket = useStore(basketStore)
  await sleep(5)
  seen.last.value = guest
  basket.add(guest)
  return { note: ctx.url.searchParams.get('note'), local: String(ctx.locals.guest), late }
}

export default function Page({ data }: PageProps<'/account'>) {
  return (
    <>
      <p>
        {data.note} {data.local}
      </p>
      <Basket client:load />
      <Suspense fallback={<p>Your orders are on their way</p>}>
        <Await value={data.late}>{(text) => <p>{text}</p>}</Await>
      </Suspense>
    </>
  )
}
