import { type HeadData, Show } from 'fyrqo'
import { Counter } from '../../components/Counter.tsx'
import { Note, Panel } from '../../components/Panel.tsx'

export const head: HeadData = {
  title: 'Islands around server content · Fyrqo',
  description: 'The panels are interactive. What they hold stays server HTML.',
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
      <Note>{'a > b & "c"'}</Note>
    </>
  )
}
