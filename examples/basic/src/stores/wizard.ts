import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

/**
 * A multi-step flow kept in the visitor's session (`scope: 'session'`, under `fyrqo:wizard`): either runtime reads
 * the copy the other saved.
 */
export const wizardStore = defineStore(
  'wizard',
  () => {
    const step = signal(1)
    const answers = signal<string[]>([])
    function answer(text: string) {
      answers.value = [...answers.value, text]
      step.value = step.value + 1
    }
    return { step, answers, answer }
  },
  { scope: 'session' },
)
