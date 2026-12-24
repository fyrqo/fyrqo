---
"fyrqo": patch
---

TypeScript takes ordinary HTML that it refused: every event of its DOM library (`onEnded`, `onTimeUpdate`, `onPlay`, `onResize`, `onFullscreenChange` and 32 more), the attributes of the HTML standard that were missing (`defer`, `async`, `preload`, `size`, `srcdoc`, `closedby`, `itemscope`, `imagesrcset`, `accept-charset`, `<object data>`), `<meta property>`, `webkitdirectory`, `frameborder` of embed codes, and the elements of MathML. `on:` with the name of an event works on every element: `<div on:shop-change={…}>`.

Changes (Pages): on a custom element, the value of `on:` has to be a function or `undefined`. `on:done={ready && save}` is a type error: it gives `false` while `ready` is false, and the browser throws for a handler that is `false`.

**What to do:** write `on:done={ready ? save : undefined}`.

Changes (Pages): the types of elements know these names, so a component whose props extend an element's cannot give one of them another type. `interface PanelProps extends Base { onResize?: (width: number) => void }` or `data?: Row[]` is a type error, with `type Base = JSX.IntrinsicElements['div']`.

**What to do:** take the element's own prop out: `interface PanelProps extends Omit<Base, 'onResize'> { onResize?: (width: number) => void }`.
