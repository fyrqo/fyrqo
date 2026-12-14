import { signal } from 'fyrqo'

export function Counter(props: { start?: number }) {
  const count = signal(props.start ?? 0)
  return (
    <div>
      <p>Count: {count.value}</p>
      <button type="button" onClick={() => count.value++}>
        Add one
      </button>
      <label>
        Name <input name="name" onInput={(e) => (name.value = e.currentTarget.value)} />
      </label>
      <output>{name.value ? `Hello ${name.value}` : ''}</output>
    </div>
  )
}

const name = signal('')
