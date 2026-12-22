import { computed, type ParentProps, signal } from 'fyrqo'

export function Counter(props: ParentProps<{ start?: number }>) {
  const count = signal(props.start ?? 0)
  const double = computed(() => count.value * 2)
  return (
    <div class="counter">
      <button type="button" onClick={() => count.value--} aria-label="Decrement">
        −
      </button>
      <output aria-live="polite"> {count.value} </output>
      <button type="button" onClick={() => count.value++} aria-label="Increment">
        +
      </button>
      <p class="double">Double: {double.value}</p>
      {props.children}
    </div>
  )
}
