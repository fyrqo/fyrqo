import { SERVICE_PARALLEL } from '#config/defaults-services'

/** `fyrqo --help` after the version line: also what scripts/docs.test.ts checks docs/guide/cli.md against. */
export const HELP = `Usage: fyrqo <command> [options]

Commands:
  init      Initialize a directory, preserving existing files (--dry-run for a preview, --yes for defaults)
  generate  Create a page, layout, route, server, error, 404, island, store, channel or contract (alias: g).
            Use --methods GET,PATCH for endpoints and --service <name> in a services project
  dev       Start the dev server with live reload
  build     Build for production (runs the configured adapter); build <service>…: those services, into dist/<service>
  preview   Serve the production build locally
            dev, preview and build accept <name>, --service <name> or --all.
            Without a name: defaultService, a terminal picker, or all apps in CI.
            --parallel[=N] starts all or the named apps concurrently, ${SERVICE_PARALLEL} at a time by default.
  deploy    Plan, apply or roll back named app releases (--release <revision>, --all, --json)
            deploy proxy <service> runs the built-in TCP proxy for one named app.
  config    Show effective settings (config show [names]) or compare two apps (config diff <a> <b>)
  resources Inspect the current host allocation and requested resource limits for each app
  start     Run the build (the TS server or the Rust binary, as built); start <service>…: those services
  routes    List every route, page or endpoint, and whether \`backend.routes\` (or --include/--exclude) serves it;
            routes <service>: that service's
  jobs      List the jobs [--service name] of the last build and their next runs; jobs failed [--limit <n>],
            jobs retry <id>, jobs send <name> [json]: the dead letters and the queue of the database driver
  add       Add npm packages (-d: as dev dependencies), crates with crate:<name> (fyrqo add zod crate:argon2),
            or what a feature needs:
            images, icons, og, cloudflare, tauri. Use --npm for a package with a feature name.
            api, contracts, service <name>, adapter <name>, i18n, pwa, api-docs, store <name>, channel <name>,
            sessions, prismora [--dry-run] [--service name] [--no-install]
  check     Check project conventions and list islands without bundling (--json for tools).
            --targets: what of the app stays JavaScript on a server in Duoryn and in Rust, and why
  packages  Check which npm packages compile to Rust, and write fyrqo.packages.json; packages <name>: that one.
            --check writes nothing and exits 1 when the file is out of date (CI), --target <name>: one target
  mcp       Serve the installed guide and project tools over stdio
  doctor    Check the project's setup (versions, config, generated types, secrets in git) and say how to fix it
  info      Versions and effective targets for a bug report (--json for tools)
  sync      Write generated types (.fyrqo/types: routes, CSS imports, rust: and duo: imports, locales, adapter bindings,
            clients: fetches each client's OpenAPI document and keeps a copy, which builds read)
            --workspace emits shared contract types then syncs each app in package.json workspaces
  api verify <url> --contracts <package-or-file>  Check a deployed API against local contracts
  api diff <old> <new>  Changes between two OpenAPI documents (files or URLs), breaking or not;
            --fail-on breaking exits 1 on a breaking one (CI), --json prints them as JSON
  i18n      extract, inspect <text>, status, diff, check [--locale code] [--route path] [--json],
            check --ci --min 100 --no-fuzzy --no-ai, add <code> [--from code], prune
            export --locale code, import or pull --locale code [--file path],
            translate --locale code [--dry-run | --watch | --queued], review --locale code, approve --locale code --key id
            Choose the app with --service name.
  migrate typed-routes  Rewrite PageProps<ReturnType<typeof loader>> in route files to PageProps<'/route'>
  migrate one-package   Move from the @fyrqo/* packages to fyrqo alone: imports, tsconfig, package.json
  tauri init  Scaffold src-tauri for desktop and mobile [--service name] [--identifier com.example.app]

Options:
  --usage <target>     CPU admission target (inherit, full or a percentage)
  --cpu <allocation>   Cores or a percentage of available CPU time
  --memory <size>      Limit the command's process tree, e.g. 2GiB
  --workers <count>    Server workers (auto or a positive whole number)
  --jobs <mode>        Built server: run the jobs next to HTTP (on), not at all (off) or alone (only; env FYRQO_JOBS)
  --build-jobs <n>     Bound the image and Rust build pools
  --runtime <name>     Backend runtime: ts, rust or duoryn (experimental) (default: config \`backend.runtime\`, env FYRQO_RUNTIME, else ts)
  --system <name>      What the server runs on, when it is not this machine's system: linux-x64, linux-arm64-musl … (config \`backend.system\`)
  --include <paths>    Serve only the routes under these comma-separated paths (env FYRQO_ROUTES_INCLUDE)
  --exclude <paths>    Leave out the routes under these paths (env FYRQO_ROUTES_EXCLUDE)
  --host <address>     Bind dev or preview to a specific interface (default: loopback)
  --allow-host <names> dev: also answer for these comma-separated host names (config \`dev.hosts\`)
  --port <n>           Port (default: config \`port\`; preview uses the next one; the next free port if taken)
  --strict-port        Fail instead of moving to the next free port
  --root <dir>         Project root (default: current directory)
  --cf-env <name>      Cloudflare: the wrangler environment to build, sync or dev for (env CLOUDFLARE_ENV)
  --report <mode>      build: summary, routes (default) or files (also list JavaScript chunks)
  --sbom               build: also write the app's SBOM (CycloneDX) to dist/sbom.cdx.json (config \`sbom\`)
  -v, --version
  -h, --help
`
