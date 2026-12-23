---
"fyrqo": patch
---

Changes (State): the types of a store's `$snapshot`, `$patch` and `$subscribe` know its fields. `cart.$snapshot().items` has the type of `items` instead of `unknown`. `$patch({ itmes: [] })`, a value of another type and a computed in `$patch`, and a function's name in `$reset`, `pick`, `omit` or `handoff` are type errors; `history({ fields })` takes only fields of its store. Before, all of these compiled and did nothing at run time, or stored a wrong value. In development, `$patch` names what it can set nothing for. New types: `StoreData<T>` for a snapshot, `StorePatch<T>` for a patch.

**What to do:** correct the names and values that the type check shows; casts such as `$snapshot() as CartData` can go. A field that `setup` returns through `readonly()` is not in `$patch`: change it with a function of the store, or return the signal itself. If you wrote `StoreMeta<'items' | 'open'>`, write `StoreMeta<Cart>` with the type of the fields. In a function for any store, take `store: StoreMeta`, whose `$patch` accepts any data.
