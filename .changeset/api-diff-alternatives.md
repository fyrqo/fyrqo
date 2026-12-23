---
"fyrqo": patch
---

`fyrqo api diff` compares unions as sets of alternatives, and looks at every rule of a schema. An object that becomes a union, or a union that becomes an object, is reported as breaking when an old client can break on it. Before, that counted as a wider or narrower type and passed. What can't be shown to fit is breaking.

`fyrqo api verify`, `api.implements` and the changelog in the API reference use the same comparison.

Changes (API): `fyrqo api diff --fail-on breaking`, `fyrqo api verify` and the build with `api.implements` can stop on a change that passed before.

**What to do:** read the lines marked `breaking`. If the change is meant, publish it as a new version of the API, or keep the old form beside the new one, for example as one more branch of the union.

**What else changes for an app**

- These are compared now too: `additionalProperties`, `patternProperties`, `propertyNames`, tuples, `multipleOf`, `uniqueItems`, `contains`, `not`, `if`, `dependentRequired`, `dependentSchemas`, the `unevaluated…` keywords, discriminators, and keywords beside a `$ref`. A field added to an answer that allowed no other fields is breaking.
- No longer reported: another order of branches, and the same type in another form (`nullable` or a union with `null`, `enum` or a union of `const`s). Two paths that differ in the name of a parameter only, each with its own methods, are two sets of operations.
- Large documents whose schemas name each other are compared in seconds. A schema with a name is reported once for each body, at the nearest place that uses it, and a body lists up to 100 breaking changes and 100 others.
