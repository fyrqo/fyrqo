import type { HeadData } from 'fyrqo'
import { sleep } from 'fyrqo/server'

export const head: HeadData = { title: 'Async component · Fyrqo' }

/** An async component: fetches its own data on the server. */
async function Forecast(props: { city: string }) {
  const temp = await sleep(300, 21)
  return (
    <p class="forecast">
      {props.city}: {temp}°C
    </p>
  )
}

export default function AsyncPage() {
  return (
    <>
      <h1>Weather</h1>
      <Forecast city="Lisbon" />
    </>
  )
}
