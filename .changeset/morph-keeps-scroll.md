---
"fyrqo": patch
---

Client navigation keeps a layout's scroll positions when it starts a custom element again. When the server sends
other markup for a defined custom element (a nav filter whose current link changed), the router puts a new one in its
place; until that one drew, the box around it had nothing to scroll, so a sidebar went back to its top on every
page. The boxes it sits in now keep where they were.
