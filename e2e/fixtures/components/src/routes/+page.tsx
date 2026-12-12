import { AwaitEditor } from '../components/AwaitEditor.tsx'
import { KeyedRows } from '../components/KeyedRows.tsx'
import { RecordImage } from '../components/RecordImage.tsx'
import { RetryPanel } from '../components/RetryPanel.tsx'
import { ShowAccount } from '../components/ShowAccount.tsx'

export const head = { title: 'Components' }

/** One island per finding of the GPT audit of 2026-12-12 (73 to 77), each live from the start. */
export default function ComponentsPage() {
  return (
    <>
      <h1>Components</h1>
      <ShowAccount client:load />
      <KeyedRows client:load />
      <RetryPanel client:load />
      <AwaitEditor client:load />
      <RecordImage client:load />
    </>
  )
}
