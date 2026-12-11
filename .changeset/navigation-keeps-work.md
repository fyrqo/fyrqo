---
'fyrqo': patch
---

Client navigation keeps what the visitor did. Found by the GPT audit of 2026-12-11 (findings 35, 47, 48, 49, 50, 51, 53, 55 and 56).

- **A guard that says no finds the page untouched (finding 47).** A `beforeNavigate` guard that took longer than `showAfter` to answer was asked while the `+loading` page had already replaced the content: the editor's island was disposed, and a visitor who chose to stay found the draft gone. The `+loading` page now waits for the guards; progress (`data-nav`, `navigation.state`) shows meanwhile.
- **Saving a second record sends that record (finding 48).** The morph kept a field it found again and only updated its attributes, so a field edited on `/records/1` still held the edit on `/records/2` (`value` "Ada draft", default "Bea"), and Save there sent the first record's draft. A field now keeps what was typed only while the server sends the same thing for it: the same default, name and type, in a form that goes to the same address with the same hidden fields. Otherwise it shows what the server sent, and a chosen file is dropped. `refresh()` and a form posted back to its own page keep a draft, as before.
- **A `<details>` the visitor opened stays open from page to page (finding 53).** The next page's markup had no `open`, so the morph removed the one the visitor had just set, though the guide promised it would stay. `open` on a `<details>` or `<dialog>` is now the visitor's while the server sends what it sent before, and the server's once it sends the other. A `<dialog open>` the server sends is no longer closed and opened again by every navigation, and stays dismissed once dismissed.
