---
"fyrqo": patch
---

A Rust build takes tables of any size, and `.json` files.

Changes (Build): a long list or object written in your code (a price list, the towns of a country) goes into the Rust program as data, also one with constants in it (`unit: KG`). It was compiled as code: 500 rows took more than half a minute and 1.2 GB of memory, and 1,000 rows more than 3 GB. 5,000 rows take a few seconds now.

Changes (Build): `import stock from './stock.json'` and `import { rows } from './stock.json'` work in a Rust build as in a TypeScript one.
