---
"fyrqo": patch
---

Changes (Pages): `fyrqo dev` warns when an island draws a part of a table or a select (`<tr>`, `<td>`, `<option>`). An island has an element around it, which HTML does not allow there: the browser moves the island out of the table, and it never reacted, without a word. Make the whole table the island.
