---
"fyrqo": patch
---

Client navigation: Back to a place in a page (`/docs#install`) loads that page once when there is a new deploy, when the server fails or when the connection is gone. Before, the page being left stayed on screen under the other address, and the router asked the server for the new one again and again.

`refresh()` at an address with a `#fragment` loads the new version of the page too, in both navigation modes. So does a language switch that keeps the address.
