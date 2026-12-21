# Governance

## Roles

- **Users**: anyone using Fyrqo. Feedback through issues and discussions is a contribution.
- **Contributors**: anyone with a merged PR.
- **Maintainers**: review and merge PRs and triage issues for the packages they own (see `.github/CODEOWNERS`). Nominated by an existing maintainer after sustained, quality contributions, and confirmed by lazy consensus of the core team (7 days).
- **Core team**: maintainers responsible for project direction, releases, RFC acceptance and the brand. The founder leads the core team during 0.x.

## Decisions

- Day-to-day: lazy consensus on PRs (one maintainer approval; two for `core`, `compiler` and `dom`).
- The core team decides public APIs and defaults after a 7-day RFC comment period. During 0.x,
  when the founder explicitly commissions and approves a change, the RFC records that decision
  and its scope directly. New proposals outside that decision follow the normal review process.
- Disagreements are escalated to the core team. If consensus fails, the core team votes by simple majority, and the lead breaks ties.

## Stability promise

- Semver. Before 1.0, minor versions may break APIs, with changesets and migration notes.
- Deprecations warn for at least one minor version before removal.
- Size budgets in `scripts/size-check.ts` only go up via an RFC.

## Inactivity

Maintainers inactive for 6 months move to emeritus and can return at any time.
