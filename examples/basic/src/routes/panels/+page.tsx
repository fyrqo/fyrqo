import { For, type HeadData, Show } from 'fyrqo'
import { Counter } from '../../components/Counter.tsx'
import { Note, Panel } from '../../components/Panel.tsx'

export const head: HeadData = {
  title: 'Islands around server content · Fyrqo',
  description: 'The panels are interactive. What they hold stays server HTML.',
}

interface Topic {
  name: string
  topics?: Topic[]
}

const TOPICS: Topic[] = [
  {
    name: 'Server',
    topics: [{ name: 'Loaders' }, { name: 'Actions', topics: [{ name: 'Forms' }] }],
  },
  { name: 'Browser' },
]

/** A component that renders itself, for the topics below a topic. */
function Topics(props: { of: Topic[] }) {
  return (
    <ul>
      <For each={props.of}>
        {(topic) => (
          <li>
            {topic.name}
            {topic.topics && <Topics of={topic.topics} />}
          </li>
        )}
      </For>
    </ul>
  )
}

export default function PanelsPage() {
  const later = false
  return (
    <>
      <h1>Islands around server content</h1>
      <Panel title="one element">
        <p id="one">Rendered on the server only.</p>
      </Panel>
      <Panel title="several">
        <p id="several">First</p> then {2} more
        <Show when={!later}>
          <em>and this</em>
        </Show>
      </Panel>
      <Panel title="text">{'a > b & "c"'}</Panel>
      <Panel title="an island">
        <Counter start={1}>
          <small>It starts on its own.</small>
        </Counter>
      </Panel>
      <Panel title="nothing">{later && <p>Later</p>}</Panel>
      <Panel title="a tree">
        <Topics of={TOPICS} />
      </Panel>
      <Note>{'a > b & "c"'}</Note>
    </>
  )
}
