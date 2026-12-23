import type { PageProps } from 'fyrqo'

export const head = { title: 'Team' }

export default function TeamPage(props: PageProps<'/errors/teams/[team]'>) {
  return <h1>Team {props.params.team}</h1>
}
