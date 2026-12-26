---
'fyrqo': minor
---

A server in Duoryn sends the app's files itself: scripts, styles, images and what is in `public/`, with the same headers as before. Until now each of them went through the JavaScript beside it. It does so in every app, also in one whose routes are all answered by JavaScript. Prerendered pages and parts of a file (`Range`) stay with the JavaScript.
