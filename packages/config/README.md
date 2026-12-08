# @fyrqo/config

The single home of every Fyrqo default, plus per-environment values and option validation.
Other Fyrqo packages import their defaults from here; nothing else in the framework hardcodes a
path, port, limit or timeout.

- `@fyrqo/config/defaults`: named constants (tree-shakeable, safe to import in browser code).
- `resolveEnv(value, stage)`: an option may be a value or `{ dev, preview, production }`.
- `validate(options, schema)`: unknown or mistyped options fail at startup with the exact path
  and a "did you mean" hint.

You don't install this directly: it comes with `fyrqo`.
