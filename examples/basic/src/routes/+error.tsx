import type { ErrorProps } from 'fyrqo'

export const head = ({ data }: { data: ErrorProps }) => ({ title: `Error ${data.status}` })

export default function ErrorPage(props: ErrorProps) {
  return (
    <section class="error-page">
      <h1>Error {props.status}</h1>
      <p class="message">{props.message}</p>
    </section>
  )
}
