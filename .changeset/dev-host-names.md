---
"fyrqo": minor
---

Changes (Build): `fyrqo dev` answers only for host names that it knows: `localhost`, the names below it, IP addresses, the name of your machine (also as `my-laptop.local`), the `hosts` of your services, the domains of `i18n` and its `site`. A request with another name gets a `403` that says how to allow it. This keeps other websites away from the server on your machine. The new option `dev.hosts` and the flag `--allow-host` add names.

**What to do:** if you open dev through a tunnel, a proxy, a name in your hosts file or the name of a container (`http://app:3000`), add that name: `dev: { hosts: ['shop.test', '.ngrok-free.app'] }` in `fyrqo.config.ts`, or `fyrqo dev --allow-host shop.test` for one run. A dot in front takes every name below it.
