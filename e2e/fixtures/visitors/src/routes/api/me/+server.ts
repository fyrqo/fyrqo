import { json, type RequestContext, sleep } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { basketStore } from '../../../stores/basket.ts'

export async function GET(ctx: RequestContext) {
  const basket = useStore(basketStore)
  await sleep(5)
  return json({
    session: ctx.session.get('guest'),
    cookie: ctx.cookies.get('guest'),
    basket: basket.names.value,
    locale: ctx.locale,
  })
}
