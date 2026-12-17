---
title: Coding assistants
description: Use the installed guide, inspect routes and check an app with Fyrqo's local tools.
section: Getting started
order: 5
---

# Coding assistants

Start in the app directory. Run **bunx fyrqo info** for versions and **bunx fyrqo check --json**
for setup diagnostics, route errors and the modules the compiler treats as islands.
Check reads source files without bundling. Run the project's typecheck and build as well.
The build checks the full browser import graph and scans for private values.

## Connect an assistant

In a trusted app, configure an MCP stdio server named **fyrqo** with the command
**bunx --no-install fyrqo mcp**. Set its working directory to the app root.
Project tools load your configuration as code. The installed package includes the matching guide,
so reading it works offline. No account or model API key is needed.

- Use **docs_search** with a query, then **docs_read** with the page name and optional heading.
- Use **routes** to see the page, layouts and endpoint for a route. Supply a path to filter results.
- Use **config** to check a key and its default. **check** has the same diagnostics as the CLI.
- **size** reads the last production build's compressed JS sizes. A route's total includes reachable
  chunks, including lazy imports. The configured budget still covers the whole application.
- **create_route** writes a new page, layout, server endpoint, error or 404 file using the project's route directory. Review the path first. Existing files and symlinks are refused.

## Build a screen with Prismora

Run these commands from a new Fyrqo app with Bun installed.

```sh
bunx @prismora/cli init --framework fyrqo
bunx prismora add dashboard --json
bunx prismora add dashboard --write
bunx fyrqo sync
bunx fyrqo check
bun run typecheck
bun run build
```

Use Prismora 0.12.1 or later for TSX previews. Review the template's sample data and remove unused
features before setting a production budget. The [styling guide](/docs/styling) covers CSS and controls.
