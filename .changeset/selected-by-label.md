---
"fyrqo": patch
---

Changes (Pages): a `<select value={…}>` that the server renders finds an `<option>` without a `value` by its text as a browser reads it. An option whose text has `&`, `<`, `>`, a quote or an apostrophe (`Côte d'Ivoire`), or a line break, was never selected: the form showed the first option.
