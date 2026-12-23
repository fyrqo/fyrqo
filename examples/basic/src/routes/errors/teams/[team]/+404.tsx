import type { ErrorProps } from 'fyrqo'

export const head = { title: 'Page not found' }

export default function TeamNotFound(props: ErrorProps) {
  return (
    <h1 class="team-404">
      Team {props.params.team} has no {props.url.pathname}
    </h1>
  )
}
