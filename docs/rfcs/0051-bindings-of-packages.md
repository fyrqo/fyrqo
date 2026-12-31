# RFC 0051: Bindings that a package brings

- Start date: 2026-12-30
- Author(s): axxra
- Status: implemented (2026-12-30; accepted on 2026-12-30, the founder asked for a binding in `env` whose calls need no API between them)

## Summary

`bindings: { DB: 'some-package' }` in the config puts an object of a package into `ctx.platform.env`, on every host. A
package may bring a second form of its methods, in Duoryn. A server in Duoryn then calls them itself, and a route that uses
the binding no longer goes to the JavaScript.

## Motivation

On Cloudflare a database is `ctx.platform.env.DB`: the host gives it, and the app has no address and no key. Elsewhere an
app imports a client, and each test and each host replaces it in its own way.

For a server in Duoryn the client is also where compilation ends. It is a class of a package with a socket in it, so
every route that reads the database runs in Bun behind the program. Those are the routes that matter most.

## Design

### The app

```ts
export default defineConfig({ bindings: { DB: 'some-package' } })
```

- The name is that of the member of `env`, and of the export that the module has. The value is a package or a file of the
  app (`'./src/db.ts'`), which may build it first: `export const DB = database<Schema>()`.
- `fyrqo sync` types `ctx.platform.env.DB` with the type of that export.
- The module loads with the server, on each runtime. A variable of the process with the same name gives way to it. On
  Cloudflare `fyrqo sync` refuses a name that the Worker's own config has too, as one of the two would be lost.
- Only the server has it. A browser bundle never contains the module.

### The package

```json
"fyrqo": {
  "native": {
    "duoryn": "./native/database.duo",
    "exports": ["DB", "database"],
    "parts": ["collection"],
    "asks": ["collection.get", "collection.find"]
  }
}
```

- `exports` names what the package exports of the object: the object itself, or a function that gives it when it is called
  without arguments. The compiler follows them by name: `export const DB = database<Schema>()` in a file of the app is the
  object too. A function with arguments is not known, as nothing says what they change.
- `parts` names the methods and properties that give another part of the object and no promise: `DB.collection('users')`,
  `DB.guests`. Everything else gives a promise, and is called with `await`.
- The file has `fn call(path: Text, given: Text) -> Result<Text>`. For `DB.collection('users').get('ann')` the path is
  `collection.get`, and `given` is `[["users"],["ann"]]`: the arguments of each call as JSON. `undefined` is `null` there. A property has an
  empty list: `DB.guests.pass(token)` is `guests.pass` with `[[],["…"]]`.
- `Ok` has the result as JSON, and an empty text for `undefined`. `Err` has the message of an error that the call throws.
- `asks` names the paths that change nothing. An empty `Err` of one of these says that the function can't tell the result.
  The JavaScript then runs the route from its start, as it does wherever the program can't go on.
- `calls` (optional) names the other paths that the file has. A path in neither list stays JavaScript, which the build
  decides and says. Without `calls` the file has every path. So a method that a package adds later and leaves out here costs
  speed, and never a wrong answer.
- After any other call there is no second run: the change is made. An empty `Err` there throws an error of Fyrqo's, which
  says that the change may have been made and that its answer can't be told.
- An argument that JSON can't hold, such as a `Date` or a `bigint`, is found by the build. The route stays JavaScript.
- The package's own types decide the shape. The program checks the JSON against them, as with `await answer.json()`, and
  `json(user)` sends all of it, also what the type says nothing of, and also when a function of the app gave it.
- The calls of one `Promise.all()` are made one after the other. All are made, also when one of them fails, and the first
  error is thrown.
- The build compiles the file with the program. A file that the compiler of the app can't compile, because it needs a newer
  Duoryn, leaves the routes to the JavaScript, and the build says so.

### What stays JavaScript

The object as a value (`save(ctx.platform.env.DB)`), spread arguments, `error.code` in a `catch`, and a `Promise.all()` over
a list whose length only the request knows when its calls change something. In a Rust server all calls of such an object are
JavaScript beside it, until a package can bring a crate.

## Later

- A code of an error as the first word before `: `, so that `error.code` in a `catch` has a form.
- Several calls of one `Promise.all()` at once.

## Drawbacks

A package has two forms of one thing, and they can differ. The package has to test them against each other.

## Alternatives

- **Compile the package's TypeScript.** A client holds a connection in an object that lives between requests. No form for
  that exists in a program whose requests run in processes of their own.
- **One function for each method, with types.** Shorter to call, but every method with a type parameter needs JSON anyway.
- **A driver in Fyrqo.** Fyrqo has interfaces for storage and no drivers.
