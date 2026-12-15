# RFC 0020: Fyrqo's principles, enforced by CI

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-15; accepted 2026-12-11, when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

Fyrqo's principles become checks that fail CI:
1. every value can be changed by the app, and nothing is forced;
2. no JavaScript unless a feature needs it;
3. low memory and high speed;
4. fully typed, with no escapes;
5. types from end to end.

Each principle gets a measured starting point and a ratchet: the number can only go down.

## Motivation

The principles are in `AGENTS.md`, but only some are checked:
- `noExplicitAny` is an error, and `scripts/types.test.ts` keeps a budget for type escapes that can only go down;
- the client size budgets and Lighthouse run in CI;
- defaults must live in `defaults.ts`.

Measured on `main` today:

| Principle | Measured | Problem |
| --- | --- | --- |
| Configurable | 180 defaults in `defaults.ts`; 66 aren't config options | Some are set through adapter or function options (fine), but some are hardcoded behaviour: `I18N_UNLOCALIZED` fixes `/api` |
| Typed | Budgets in `scripts/types.test.ts`: 4 `any`, 37 `as unknown as`, 14 `as never`, 0 suppressed errors | Casts to a named type aren't counted, and there are 814 of them (280 in the compiler); a count that falls doesn't lower its budget; no date for 0 |
| No JS | Size budgets per bundle | No check that a feature without islands adds no script to a page |
| Memory and speed | Lighthouse, size | See RFC 0017 |

## Detailed design

### 1. Every value can be changed

- **Rule:** every constant that changes behaviour lives in `defaults.ts` and has exactly one of these:
  - a config option (`schema.ts`);
  - an option of the adapter or function that uses it (for example `cloudflare({ compatibilityDate })`,
    `defineStore(…, { persist: { debounce } })`);
  - an `internal` mark with a reason: a protocol detail that the browser and server must agree on, which isn't
    the app's to change.
- **Check:** `scripts/defaults.test.ts` reads every export of `defaults.ts` and fails if one has none of the three.
  The generated `config.md` gets a second table, "Fixed by design", that lists the internal ones and why, so
  nothing is silently forced.
- **Audit:** all 66 are classified in the first PR. The ones that only lack a way to change them get one. Known
  so far: `I18N_UNLOCALIZED` (RFC 0019 computes it from the build, plus `i18n.unlocalized`), the island
  visibility margin and idle timeout, ISR host limits, the realtime queue limit, the image pixel limit and the
  store debounce.
- **Conventions are defaults, never requirements:** `src/routes`, `src/channels`, `src/hooks.ts`, `src/worker.ts`,
  `public/`, `/_fyrqo` and `.fyrqo/` are each a config option. A test renames every one of them in a fixture app
  and builds it on both runtimes.
- **Opt-out:** every feature that does something by default (compression, ETags, prefetch, security headers,
  preloads) has a documented way to turn it off. The audit lists each one, and the test fixture turns them all off
  and checks they're gone.

### 2. No JavaScript unless a feature needs it

- A page sends JavaScript only for:
  - islands;
  - opt-in client navigation;
  - declared preferences;
  - before-paint modules (RFC 0014, capped in bytes);
  - the service worker, when the app turns it on.
- **Check:** a fixture app turns on every server-side feature (i18n, images, link previews, security, ISR,
  OpenAPI, sitemaps) and no islands. Every built page must have no `<script>` except JSON data blocks. A new
  feature that adds a script fails until it's listed with a reason.
- Every RFC's Cost section states the feature's client bytes. 0 is the default answer.

### 3. Low memory, high speed

RFC 0017 is the contract: bounded caches, leak tests, benchmarks against `main` and size budgets.

### 4. Fully typed, with no escapes

- **The ratchet exists** (`scripts/types.test.ts`): budgets for `any`, `as unknown as`, `as never` and suppressed
  errors in `packages/fyrqo/src`, which fail when a count rises. It gains:
  - two more counts: non-null assertions, and casts to a named type (`as Foo`; not `as const`);
  - a failure when a count is below its budget, so a gain must be written down and can't be spent later;
  - the same budgets for `packages/create-fyrqo/src` and `scripts`.
- **Target: 0 escapes by 1.0:**
  - **Compiler:** 280 of the 814 named casts and 17 of the `as unknown as` are in the compiler, from oxc's AST
    types. One typed adapter module (`compiler/ast.ts`) with type guards replaces them.
  - **Then area by area,** largest first: cli (113), dom (67), adapters (54), openapi (48), api-docs (44),
    server (40), realtime (36), serve (30), core (29), store (20). Each area's PR lowers the budget.
  - **DOM runtime:** its casts become guards (`isElement`, `hasShadowHost`).
  - **Public types:** the `any` in public type positions (`ElementType` props, the untyped client) become
    `unknown` with overloads, or get a type test showing why `any` is required.
- **Public types are tested:** every public export has a type test (`expectTypeOf`, in `packages/fyrqo/test`)
  covering inference, errors on wrong input, and generated types.
  - **Check:** `scripts/public-types.test.ts` lists every export of every entry point (the `exports` of the
    package, followed through `export … from`) and fails, naming them, for those no file of
    `packages/fyrqo/test/types` imports from that entry point and names in an `expectTypeOf(…)` subject. Those files
    are type-checked by `bun run typecheck`, never run. The generated route types are tested by
    `test/cli/fixtures/typed-app`.
- **Generated types for everything the app defines:**
  - routes and `href`;
  - loader data;
  - API paths and errors;
  - channels;
  - stores;
  - environment variables;
  - translation keys;
  - preferences;
  - Cloudflare bindings.

  They're all written by `fyrqo sync` and kept current by `fyrqo dev`. Strict TypeScript settings
  (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) are the starter's defaults.

### 5. Types from end to end

The database or schema source, then the API (RFC 0019), then pages and islands, then stores (RFC 0016). RFC 0021
covers where the types come from.

## Cost

CI only: a few seconds for the ratchet, and one fixture build per check.

## Alternatives

- **Rely on review:** the numbers above show it doesn't hold.
- **Fix everything at once before adding checks:** the ratchet locks in today's state now, and each later PR only
  goes down.

## Adoption

No change for apps, except new options where values were fixed.

## Implementation plan

1. The ratchet's additions, and the classification check for defaults with the "Fixed by design" table.
2. Options for every default that should have one, and the renamed-conventions fixture.
3. The no-JS fixture.
4. Typed AST adapter and DOM guards, bringing `as unknown as` to 0.
5. Type tests for every public export.

## Decided

Nothing was left open.
