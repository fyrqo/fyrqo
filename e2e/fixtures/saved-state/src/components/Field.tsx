import { onMount } from 'fyrqo'
import { useStore } from 'fyrqo/store'
import { wizard } from '../stores.ts'

/** One answer of the wizard, and both as they are now. */
export function Field(props: { name: 'name' | 'city' }) {
  const store = useStore(wizard)
  let form: HTMLFormElement | undefined
  onMount(() => form?.setAttribute('data-ready', ''))
  return (
    <form ref={(el) => (form = el)}>
      <input
        id={props.name}
        aria-label={props.name}
        value={store[props.name].value}
        onInput={(e) => (store[props.name].value = e.currentTarget.value)}
      />
      <output>{`${store.name.value} / ${store.city.value}`}</output>
    </form>
  )
}
