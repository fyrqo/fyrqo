---
"fyrqo": patch
---

Changes (Languages): on Duoryn, an object with fixed fields counts and collects by a name with a type: `counts[row.state]++` and `lists[row.state].push(row)`. The function of `text.replace(…)` gets the groups of a match, `JSON.stringify()` takes a value that may be missing, and `const { password, ...safe } = user` works on objects from outside, whose other fields stay in `safe`. Such code was answered by JavaScript before. A function with a name and two parameters in `text.replace(…)` stopped the whole build.
