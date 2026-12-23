import { Note } from '../../components/Note.tsx'

export const head = { title: 'Note' }

export default function NotePage() {
  return (
    <main>
      <Note client:load />
    </main>
  )
}
