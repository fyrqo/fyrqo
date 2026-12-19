---
'fyrqo': patch
---

Client navigation can now capture the first island interaction while the browser is still downloading the router. Both renderers put the inline loader after the server HTML and store state and let it run independently of the router. Pages without islands still omit the loader.
