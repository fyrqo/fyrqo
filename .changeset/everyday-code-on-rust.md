---
"fyrqo": minor
---

Changes (Rust): everyday code compiles to Rust that stayed JavaScript or stopped the build before. Arrays and objects that a function makes itself can change in place: `push`, `unshift`, `pop`, `shift`, `splice`, `sort`, `reverse`, `sums[kind] = 1`, `delete sums[kind]` and `(byKind[kind] ??= []).push(row)`, without a copy of what is there. `sort` and `toSorted` take numbers, texts and several of them in a row, `toSpliced`, `forEach`, `findLast` and `reduceRight` work, a method takes a function by its name (`rows.map(line)`, `list.filter(Boolean)`), a `reduce` may fill the object it began with, `[a, b] = [b, a]`, `for (const key in object)`, `Object.assign({}, a, b)` and `new Array(3).fill(0)` compile, and so do `Array.from`, `Object.groupBy`, `structuredClone`, `key in object`, `Math.max(...sizes)`, `JSON.stringify(value, null, 2)`, `atob`, `btoa`, `encodeURI`, `decodeURI`, `decodeURIComponent`, `String.fromCharCode`, `charCodeAt`, `codePointAt` and `crypto.randomUUID()`. The answers are the same as in JavaScript. A change of an array or an object that something else has too still stops the build, with the place and what to write instead.

On Duoryn and Rust a `sort` may take its items apart: `Object.entries(sums).sort(([, a], [, b]) => b - a)`.
