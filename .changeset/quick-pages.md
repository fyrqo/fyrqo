---
'fyrqo': minor
---

Pages need less processor time on the JavaScript server. The compiler writes an element as one text and reads each value where it stands, instead of making a list and a function for every value, a row of `<For>` is drawn without the parts that only a browser needs, and a page that waits for nothing is answered at once. A page with a list of 50 rows is answered about a third more often per second. The HTML is the same, byte for byte.

Changes (Pages): the `client code` of a page or an island that draws a list with For is a few bytes smaller.

<!-- docs: none, nothing to write or to configure differently -->
