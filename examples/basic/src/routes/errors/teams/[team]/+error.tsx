import type { ErrorProps } from 'fyrqo'

export const head = ({ data }: { data: ErrorProps }) => ({ title: `Error ${data.status}` })

export default function TeamError(props: ErrorProps) {
  return (
    <h1 class="team-error">
      {props.status} in team {props.params.team}: {props.message}
    </h1>
  )
}
