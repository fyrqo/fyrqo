---
"fyrqo": minor
---

Changes (Hosts): services of one project no longer replace each other on Cloudflare, Vercel and Netlify. Each one has its own
name, `<app>-<service>`, its own output folder and its own deploy command, which the build prints. When two would still
take the same name, route, queue or folder, the build stops and names both. An app without `services` is built as before.

**What to do when you deploy services:**

- **Cloudflare**: the Worker of the service `web` is now `<name>-web`, with the `name` of your Wrangler config. Deploy it
  with the printed command, `wrangler deploy -c dist/web/cloudflare/wrangler.json`. The first deploy makes a new Worker:
  set its secrets again. Durable Objects start empty, and the default jobs queue is `<name>-web-jobs` (`jobs.queue` keeps
  the old one). To go on with the Worker you have, add `--name <its name>` to the command, or give the service an
  environment or config with that name: `cloudflareAdapter({ env: 'web' })` as its own adapter.
- **Vercel**: the output is in `dist/web/.vercel/output`. Deploy it with
  `vercel deploy --prebuilt --cwd dist/web --project <your project>`.
- **Netlify**: the functions are in `dist/web/netlify/functions`. Deploy them with
  `netlify deploy --no-build --dir dist/web/client --functions dist/web/netlify/functions --site <your site>`.
- **Builds on the host's machines** (a connected Git repository): build one service there, with `fyrqo build web`. The
  output is then where it was. A build of two services for the same host stops there.

`fyrqo dev --all` with the Cloudflare adapter runs `src/worker.ts` once per service. The second service stopped the first
one's before. The Netlify adapter also removes the functions of earlier builds, so a schedule you removed stops running.
