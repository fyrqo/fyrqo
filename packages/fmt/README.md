# @fyrqo/fmt

Formatting helpers with **identical output on the TS and Rust runtimes**, also available as `fyrqo/fmt`. Use them in server-rendered TSX instead of `Intl` or `Date` arithmetic, so a page renders the same bytes whichever runtime it is built for.

```ts
import { bytes, date, number, plural } from 'fyrqo/fmt'

number(1234567.891, { decimals: 2 }) // "1,234,567.89"
plural(3, 'item')                    // "3 items"
date('2026-12-09T10:00:00Z', 'D MMM YYYY') // "9 Dec 2026"
bytes(1536)                          // "1.5 KB"
```

`date` formats in UTC. Tokens: `YYYY`, `MM`, `M`, `DD`, `D`, `HH`, `mm`, `ss`, `MMMM` (January), `MMM` (Jan), `ddd` (Mon); text in `[brackets]` is kept as is.

Shared fixtures run against both implementations, so the TS and Rust output can't drift. Docs: https://fyrqo.com/docs/rust-backend
