import { For, type PageProps, type RequestContext, Show, signal } from 'fyrqo'

export const head = ({ url }: RequestContext) => ({ title: `${url.hostname} · Fyrqo` })

/** The parts of a request's address, and the address as text. */
export function loader({ url }: RequestContext<'/address'>) {
  const { protocol, host, hostname, port } = url
  return {
    parts: [url.href, url.origin, protocol, host, hostname, port, url.pathname, url.search],
    text: `${url}`,
    // `null` without `?tag=`.
    tag: url.searchParams.get('tag'),
  }
}

/** The page is an island: its props reach the browser as JSON, in which `url` is the address as text. */
export default function Address(props: PageProps<'/address'>) {
  const open = signal(true)
  return (
    <>
      <h1>Address</h1>
      <p class="address">{props.data.text}</p>
      <button type="button" onClick={() => (open.value = !open.value)}>
        {open.value ? 'Hide' : 'Show'} its parts
      </button>
      <Show when={open.value}>
        <ol>
          <For each={props.data.parts}>{(part) => <li>{part}</li>}</For>
        </ol>
      </Show>
    </>
  )
}
