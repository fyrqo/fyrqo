import { Field } from '../components/Field.tsx'

export const head = { title: 'Name' }

export default function NamePage() {
  return (
    <main>
      <Field name="name" client:load />
      <a href="/city">Next</a>
    </main>
  )
}
