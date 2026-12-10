---
'@fyrqo/adapter-cloudflare': minor
'@fyrqo/config': minor
'fyrqo': minor
---

Cloudflare: the app's own `wrangler.jsonc` drives the deploy (RFC 0003):

- Workers with static assets are the default. `fyrqo build` writes `dist/cloudflare/wrangler.json` (your config, plus `main`, `assets` and the compatibility settings Fyrqo's output needs), `worker/` and `assets/`, and a `.wrangler/deploy/config.json`, so `wrangler deploy` and `wrangler dev` work from the project root with no flags. `cloudflareAdapter({ target: 'pages' })` keeps the Pages layout.
- An older `compatibility_date` is raised to the date Fyrqo is tested at, with a build note; `nodejs_compat` is added to your flags. Setting `main` or `assets.directory` yourself is a build error.
- `fyrqo build --cf-env staging` (or `CLOUDFLARE_ENV`, or the `env` option) flattens one Wrangler environment with Wrangler's inheritance rules.
- New options: `target`, `config`, `env`, `runWorkerFirst` (`false` by default: static files first; `'routes'` runs the Worker first for every route). The Cloudflare defaults live in `@fyrqo/config/defaults`, and the Rust Worker's `worker` crate version comes from there too.
