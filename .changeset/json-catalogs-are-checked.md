---
"fyrqo": patch
---

Changes (Languages): a JSON catalog (`i18n.format: 'json'`) is checked when it is read. `"msgstr": "Ayuda"`, a text where the file has a list, was cut to its first letter, on the page and in the file: now it is the translation. A field of another kind, a message that stands twice and the markers of a merge conflict stop the build with the file and the entry or the line.

Changes (Languages): a byte order mark at the start of a JSON catalog, of a file in `i18n.content` or of one for `fyrqo i18n import` is left out. Before, the JSON was refused, and the front matter of a Markdown file was read as a paragraph.
