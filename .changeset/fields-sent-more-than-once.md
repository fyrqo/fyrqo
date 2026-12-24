---
"fyrqo": patch
---

Changes (API): a query or form field that takes one value or a list, such as `s.union([s.string(), s.array(s.string())])`, is a list when it is sent more than once. Of a query only the first value arrived, and a form got a 400. The same goes for a union of objects where one branch has a list and another a single value, and for a form field whose schema has no JSON Schema (Valibot without a converter): all its values arrive.

Changes (API): `s.literal(true)`, `s.literal(1)` and `s.literal(null)` match the text of a query, a form or a path. They refused every value there. In the OpenAPI document a literal has a `type` beside its `const`.

Changes (API): the OpenAPI document describes a query that is a union with what every branch takes. It described the last branch only.

Changes (Pages): `form.values` of a [typed form](https://www.fyrqo.com/docs/data-loading#typed-forms) also has the fields that take a list, such as a group of checkboxes, as a list of texts. They were missing, so the visitor's choices were gone after an error. The other fields are also kept when one is refused because it came twice, or because of its file.

**What to do:** the type of such a field in `form.values` was `string` and is a list now. TypeScript names the places: write `form.values.tags?.includes('news')` for a checkbox.

Changes (Requests): a form with an empty file picker that the schema does not name is accepted by the TypeScript server too, as by the Rust server. It answered 400.

Changes (Requests): both servers read the same from a multipart form. On Rust its first field was lost when the form starts with an empty line, and a file whose name ends in `\` counted as a text field. On TypeScript a field lost the byte-order mark that it starts with, and such a file had quotes in its name.

Changes (Requests): the Rust server reads a query that starts with two question marks as the TypeScript server and a browser do: in `/search??q=tea` the name is `?q`. It dropped every question mark at the start and read `q`.
