---
"fyrqo": patch
---

A Rust server with JavaScript beside it shows a list or an object of a module as it is after that JavaScript changed it: `todos.push(todo)` in an endpoint that stays JavaScript, and a loader that returns `todos`. The compiled code had a list of its own, which stayed as it was at the start.

A function that stays JavaScript and changes a list that it is given, `put(todos, todo)`, no longer ends the request with a `500` ("changed argument 1: Rust keeps the value as it was"). What calls it stays JavaScript with it, where that reads the list again. The same goes for a method of a package that has the name of one of a list, such as `cache.set(post)`.

An island whose `computed()` reads a `let` that changes after it, and a function given to `ctx.defer()` that does, see the last value with the Rust server too: `let a = 1; const twice = computed(() => a * 2); a = 2` is 4. The Rust server used the value from before the change.

Changes (Rust): a constant of a module that JavaScript beside the server changes, or may change, stays JavaScript with the code that reads it. So does code that gives a list or an object to a package and reads it again after that, and a function given to `ctx.defer()` that reads a variable which changes later. A component can't stay JavaScript: the build prints a warning where one gives a package a list or an object that it or the page reads again. The browser alone renders an island with such a `computed()`. The build lists each with its line and reason. With `backend: { javascript: 'refuse' }` nothing changes for the first two, since no JavaScript runs beside that server, and the build stops at such a `ctx.defer()`.

**What to do:** nothing for the same results as with Bun. To have the code in Rust again, keep data that changes in `ctx.kv`, `ctx.db` or a store: each process has its own copy of a module's list anyway. Give a package the text that it needs, `render(post.text)`, and not the whole object, or in a component a copy, `render(structuredClone(post))`. Give a deferred function a copy, `const now = n`, and put a `computed()` after the last change.
