---
"fyrqo": patch
---

SQLite keeps whole numbers whole on every runtime.

Changes (Data): SQLite on Node keeps a whole number as a whole number, as on Bun and the Rust server. `4711` in a text column was "4711.0", `7 / ?` with 2 was 3.5, and a number above 2^53 could not be read. A `BigInt` that needs more than SQLite's 64 bits is an error on Bun, too, which stored another number.

**What to do:** on Node, look at SQL that divides by a parameter. SQLite gives a whole number for two whole numbers, as it did on Bun: `sum(price) / ?` has no decimals any more when all prices are whole. Write `sum(price) / CAST(? AS REAL)` to keep them.

Also on Node, a text column may hold values such as "4711.0" that an earlier version wrote. `UPDATE orders SET number = substr(number, 1, length(number) - 2) WHERE number LIKE '%.0'` repairs them, with your own names for `orders` and `number`. Leave out a column whose own texts end in `.0`, such as versions.
