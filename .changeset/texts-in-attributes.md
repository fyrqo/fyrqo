---
"fyrqo": patch
---

Changes (Pages): a server writes a template in an attribute (<code>id={&#96;row-${row.id}&#96;}</code>) with less work: its words are markup when the app is built, and each value between them is escaped by itself. The HTML is the same. A page with a list of 50 such rows takes about 15% less processor time on Bun.

<!-- docs: none, the same HTML with less work -->
