---
"fyrqo": minor
---

Give `reactive` state its own copy of the data you put in, and keep every row the same object.

Changes (State): `reactive(data)`, assigning, `push` and `set` copy plain objects, lists, Maps and Sets. Writes no longer reach the object you passed in, later changes to it no longer reach the state, and `reactive(data)` twice gives two states. A module constant, a store's defaults and a history step never change with the state, frozen data works, and two requests on a server share nothing.

**What to do:** if you relied on that, read and change the state itself, and share the state instead of the data. Write through the state, not into `toRaw(state)`: an object you put in there by hand is no longer made reactive.

Changes (State): `set(state, value)` updates only what differs, without `reconcile`. From another `reactive` state it copies. A value of another kind (a list into an object) is ignored.

Changes (State): when a `mutation` fails, the changes `optimistic` made to `reactive` state are undone, also new keys, list items, Maps and Sets. What was changed in the meantime stays.

Changes (State): an app that uses `reactive` loads about 2.1 KB more (brotli). For others it is a few bytes.

- A row you read and put back (`filter`, a spread, `toSorted`, `map`) stays the same row: `===` and `indexOf` find it, and `For` keeps its elements. After `$undo`, `$redo`, `$reset` and `$revert` the rows are the same objects too, and `$dirty`, `$changes()`, history and saving go on working for each one.
- A changed value in a `Map` or `Set` reaches what read it through `values`, `entries`, `forEach` or a spread. Stores see, save and reset such fields, and `set` writes into them. For that, `deep` compares the objects in a `Set`, and objects that are keys of a `Map`, by what they hold, in their order.
- `draft` works on a `reactive` object and leaves it as it was.
