import { Field } from '../../components/Field.tsx'

export const head = { title: 'City' }

export default function CityPage() {
  return (
    <main>
      <Field name="city" client:load />
    </main>
  )
}
