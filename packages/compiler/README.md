# @fyrqo/compiler

Compiles TSX for Fyrqo, in two modes:
- **dom**: hoisted `<template>` cloning plus direct signal-to-DOM bindings
- **ssr**: string concatenation with escaping

It also detects islands: components that bind events or refs, or create reactive state.

```ts
import { compile, fyrqoPlugin } from '@fyrqo/compiler'

compile(source, 'Counter.tsx', { mode: 'dom', id: 'src/Counter.tsx' })
Bun.build({ entrypoints, plugins: [fyrqoPlugin({ mode: 'ssr', root })] })
```

Built on [oxc-parser](https://oxc.rs) and magic-string.
