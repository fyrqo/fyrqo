# @fyrqo/dom

The Fyrqo client runtime (template cloning, `insert`, `attr`/`prop`/`style`/`spread`, delegated events, `render`) is about 2.4 KB brotli together with `@fyrqo/core`.

`@fyrqo/dom/loader` is the island loader (about 0.7 KB), inlined only into pages that contain islands. It hydrates on visibility, idle, load or interaction, and replays early events.

App code doesn't import this package directly; the compiler does.
