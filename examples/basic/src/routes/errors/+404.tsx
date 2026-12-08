import type { ErrorProps } from 'fyrqo'

export default function ErrorsNotFound(props: ErrorProps) {
  return <h1 class="errors-404">Nothing at {props.url.pathname}</h1>
}
