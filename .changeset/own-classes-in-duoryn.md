---
"fyrqo": minor
---

Changes (Languages): in Duoryn, an app may use classes of its own: `const orders = new Orders(rows)`, `orders.total`, `orders.find(id)`, `Orders.of(name)`. Constructors, fields, `#private` fields and methods, getters, `static` and `async` methods have a form, also from another file and for a constant that all requests share. A class that `extends` another one, has type parameters, or has a method that sets a field of `this` stays JavaScript, and so does code that takes such an object as a whole, as in `json(orders)`. `throw new RangeError('…')`, `TypeError` and the others of JavaScript have a form too, with `error instanceof RangeError`. Such routes no longer wait for the JavaScript.
