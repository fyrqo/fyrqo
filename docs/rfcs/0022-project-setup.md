# RFC 0022: Project setup: interactive create, init, add and generate

- Start date: 2026-12-11
- Author(s): axxra
- Status: accepted (the maintainer approved the plan that includes it, 2026-12-11)
- Tracking issue:

## Amendment

Route selection supersedes the deployment modes in this proposal. Project kinds select starter files only.
Use `backend.routes` and `--include` / `--exclude` to select routes on either runtime.

## Summary

`bun create fyrqo` asks what you're building and generates a working project for that answer:
- app with API, app only, API only, or a static site;
- one project or a monorepo;
- how the types and contracts are organised;
- which schema library;
- runtime and host;
- optional features.

Every question has a flag, `--yes` takes the defaults, and skipping a question generates nothing for it. The
same choices are available later in an existing project with `fyrqo init`, `fyrqo add` and `fyrqo generate`.
Nothing that's generated is required: it's plain files and config the app owns.

## Motivation

Today:
- **Few choices:** `bun create fyrqo my-app [--adapter bun|static|cloudflare|rust] [--backend ts|rust]` takes
  two flags, with no prompts.
- **No API layout:** there's no choice of app, API or both, and no example of a route with its schema or
  contract.
- **Missing setups:** nothing for a monorepo, contracts or a schema library.
- **Adapters only:** `fyrqo add` installs an adapter, and nothing else can be added afterwards.

A new user should get, in one command, the structure the docs recommend for what they're building, with examples
that show the patterns (route, schema, contract, typed call, test), and be able to say no to any of it.

## Detailed design

### 1. The questions

Asked in an interactive terminal when no flags are given. In CI (no TTY) Fyrqo never asks: missing answers take
the defaults, so scripts are reproducible.

| Question | Choices (default first) | Flag |
| --- | --- | --- |
| Project name and folder | `fyrqo-app` | positional |
| What are you building? | App with API (pages and API on one domain) · App only · API only · Static site | `--kind app-api\|app\|api\|static` |
| How is it laid out? | One project · Monorepo: `apps/web`, `apps/api`, `packages/contracts` · One project with several services (RFC 0019) | `--layout single\|monorepo\|services` |
| Where do request and response types come from? | Contracts (`src/contracts`, or the `contracts` package in a monorepo) · Schemas in each route · None: I'll bring my own | `--types contracts\|routes\|none` |
| Schema library | Fyrqo `s` · Zod · Valibot · ArkType · TypeBox · None | `--schema fyrqo\|zod\|valibot\|arktype\|typebox\|none` |
| Where does the API live? | `api` (any folder name, or none) | `--api-dir <name>` |
| Runtime | TypeScript · Rust | `--backend ts\|rust` |
| Host | Bun · Node · Deno · Static · Cloudflare · Vercel · Netlify · AWS Lambda · Rust binary | `--adapter <name>` |
| Extras (pick any, all off) | Translation · PWA · API reference page · Realtime channel · Store example · Sessions and guards · Prismora styling | `--with i18n,pwa,…` |
| Set up git, install dependencies | Yes · No | `--no-git`, `--no-install` |

- **Only valid combinations are offered.** API only hides styling and PWA. Static hides runtime choices and
  server-only extras. A flag combination that can't work (`--kind api --adapter static`) is an error that says
  why, as `--backend`/`--adapter` errors do today.
- **Deploy modes are not locked in.** "App with API" sets `backend.mode` to `app`, and the same build still
  deploys as API only with `--mode api` (as today). "App only" and "API only" just generate fewer files. The
  closing summary tells you this, in one line.
- **`--yes`** takes every default, and `--preset <name>` takes a saved set of answers (see 4).

### 2. What gets generated

Small, working examples of each pattern, chosen by the answers. Nothing else. For "App with API, contracts, Fyrqo
`s`":

```
src/
  contracts/todos.ts            # schemas and contracts: the single source of types
  routes/
    +layout.tsx  +page.tsx      # the page uses the loader's typed data
    todos/+page.tsx             # an island calling api.call(listTodos), typed
    api/todos/+server.ts        # implement(listTodos, …), implement(createTodo, …)
  hooks.ts                      # a before hook adding a typed locals value (RFC 0019)
test/todos.test.ts              # testClient: the API called in-process, typed
fyrqo.config.ts                 # only the options the answers changed, each with a comment
AGENTS.md  README.md            # describe this project's layout and commands
```

The other answers change only what they need to:
- **"Schemas in each route"** puts the schema in `+server.ts` with `route()`.
- **"None"** writes the endpoint with no schema, and a comment pointing to the docs.
- **Monorepo:** the contracts go in `packages/contracts` (its own package). `apps/api` implements them,
  `apps/web` calls them, and the workspace's `fyrqo sync` writes the types for all of them (5).
- **Services** give a `services` config with two isolated services and a typed call between them.

Every generated project passes `typecheck`, `lint`, `test` and `build` as generated, and CI checks it (6).

### 3. In an existing project

- **`fyrqo init`:** the same questions, for a folder that isn't a Fyrqo project yet.
  - It shows the files it will write first, and never overwrites one without asking.
  - `--dry-run` only lists them.
- **`fyrqo add <feature>`:** adds any extra later, or something skipped at the start.
  - **Features:** `api`, `contracts`, `service <name>`, `i18n`, `pwa`, `api-docs`, `channel <name>`, `store <name>`,
    `sessions`, `prismora`, and an adapter, as today.
  - **How it changes the project:** it adds files and config, edits `fyrqo.config.ts` through its AST (keeping
    your formatting and comments), and shows the diff.
- **`fyrqo generate`** (`fyrqo g`), for files that follow the project's choices:
  - `fyrqo g route /users/[id] --methods GET,PATCH`: the route, plus its contract and a test when the project
    uses contracts;
  - `fyrqo g page`, `layout`, `island`, `store`, `channel`, `contract`.

  Generators read the project's layout and schema library from its config, so their output matches the project.

- **`fyrqo doctor`** checks a project and says how to fix what it finds:
  - versions of Fyrqo, the runtime and the adapter that don't fit together;
  - config options that no longer exist;
  - generated types that are out of date;
  - a server-only or environment mistake (RFC 0015).
- **`fyrqo info`** prints the versions, runtime, adapter, operating system and enabled features, ready to paste
  into a bug report. It prints no secrets and no environment values.

### 4. Nothing hardcoded

- Folder names come from config (`srcDir`, the routes folder, `--api-dir`, the contracts folder), and generators
  read them, never fixed paths (RFC 0020).
- **Templates are files,** in `packages/create-fyrqo/templates/<part>/`, composed by the answers, not strings in
  code. A company can add its own:
  - `--template <git url or folder>` uses one;
  - `create.templates` in a shared config adds them to the questions;
  - `--preset <file>` answers the questions from a file, for an organisation's standard setup.
- **Monorepo types are optional:**
  - `fyrqo sync --workspace` finds the projects and contracts packages in the workspace, and writes each one's
    types.
  - `types.workspace: false` turns that off, for teams that wire types their own way.
  - Generated files only ever go into `.fyrqo/`.

### 5. Templates repository and docs

- Each kind and layout is exported to the templates repository (`bun scripts/export-templates.ts`), as the starter
  is today.
- The Quick start page shows the questions, and Project structure shows each generated layout and why it's laid
  out that way.

### 6. Tests

- Unit tests for the argument parsing and every invalid combination.
- A CI matrix creates, installs, typechecks, lints, tests and builds a representative set of combinations:
  - every kind;
  - every layout;
  - each schema library;
  - TS and Rust;
  - static and Cloudflare.
- `fyrqo add` and `fyrqo g` tests apply each feature to a generated project, then check that it still builds and
  that the config edit kept comments.

## Cost

No runtime cost. `create-fyrqo` grows by the templates and a small prompt module. It stays a separate package, so
apps don't install it.

## Alternatives

- **One starter with everything in it:** you'd delete what you don't need, which is the opposite of "only what you
  use".
- **Flags only:** fine for scripts (still supported), hard for a first-time user.

## Adoption

`bun create fyrqo my-app --adapter … --backend …` keeps working, and gives today's starter. New flags are
additive.

## Implementation plan

1. Template parts and composition, with today's starter as one combination.
2. Questions and flags, with CI and non-interactive behaviour.
3. The kinds (app with API, app, API, static), the types and schema choices, and their examples.
4. Monorepo and services layouts, and `fyrqo sync --workspace`.
5. `fyrqo init`, `fyrqo add <feature>` with config edits through the AST, and `fyrqo generate`.
6. Custom templates and presets.
7. The CI matrix, the templates export, and the docs.

The parts that depend on other RFCs (contracts, services, hooks, sessions) arrive with them. Until then, those
choices are hidden.

## Decided

- **The default kind** is "App with API".
