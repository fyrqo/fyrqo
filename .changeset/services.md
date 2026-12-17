---
'fyrqo': minor
---

Services (RFC 0031 §3): `services` in `fyrqo.config.ts` splits one repository into services, each with its own start
file (`defineService()` from `fyrqo/server`: its routes, hooks, plugins and any option of an app), port, host, TLS,
runtime, route lists and environment. `fyrqo dev` serves them all, on one port with a prefix or host each, or on a
port each (`dev.servicePorts`), and one that fails to build leaves the others serving. `fyrqo build` writes each into
`dist/<name>/`, deployable alone (`fyrqo build billing` builds one), `fyrqo start billing` runs one, on the TS server
or its Rust binary, and `start()` from the new `fyrqo/serve` does it from code. `fyrqo sync` writes `Services`, so
`createClient<Services['billing']>()` is typed from the service's schemas. An isolation check (`isolation: 'warn'` by
default, `'error'`, `'off'`) names the import chain when a service imports another's runtime code. Each service has
its own OpenAPI document and reference page, with a switcher to the others'. Without `services`, nothing changes.
