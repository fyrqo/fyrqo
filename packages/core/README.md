# @fyrqo/core

Fine-grained reactivity for Fyrqo: `signal`, `computed`, `effect`, `batch`, `untrack`, `onCleanup`, `createRoot`, context (`createContext`/`provide`/`useContext`) and control flow (`For`, `Show`, `mapArray`).

Push-pull and glitch-free, with no dependencies. Works the same on the server and in the browser.

```ts
import { computed, effect, signal } from 'fyrqo' // re-exports @fyrqo/core

const count = signal(1)
const double = computed(() => count.value * 2)
effect(() => console.log(double.value)) // 2
count.value++                           // 4
```

See [ARCHITECTURE.md](../../docs/ARCHITECTURE.md#reactivity-fyrqocore).
