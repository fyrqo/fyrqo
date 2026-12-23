---
"fyrqo": patch
---

Changes (Build): preview images (`og`) show the letters of Polish, Czech, Turkish, Vietnamese, Greek, Russian and other languages that `@fontsource/inter` has files for. They were boxes, because only its file for Western Europe was read. All preview images are drawn once more. For letters that no font of the card has (Japanese, Arabic, emoji) the build now warns and names the page and the letters.

**What to do:** when the warning appears, list a font with these letters in `og.fonts`.

Changes (Build): several files in `og.fonts` may share a name, such as the `latin` and `cyrillic` files of one family. Only the first of them was used.
