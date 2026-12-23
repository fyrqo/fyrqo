---
'fyrqo': patch
---

`localeRoute()` knows the locale of an address with a port, such as `http://acme.es:3000/gestion`, when `i18n.domains`
names the host without one. The router already did. Both runtimes.
