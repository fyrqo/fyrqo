# RFC 0037: Page delivery and resource controls

- Start date: 2026-12-22
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Decision

An island can display one server-provided slot as `{props.children}`. It must be present on first
render. Both renderers include a revision of the island HTML in its ordinary serialized props.
The browser claims existing nodes without evaluating the original JSX, transferring callbacks,
duplicating the HTML, or parsing HTML from untrusted JSON. Navigation compares revisions.
Interactive children remain separate islands outside that boundary. (Since then the revision is
an attribute of the island, `data-k`, and navigation changes the children in place:
[RFC 0006](0006-island-hydration.md).)

Localized paths follow [RFC 0007](0007-i18n.md). The opt-in covers URL prefixes and language
domains. The build extracts literals and validates translated slugs. Parameters and fragments
remain intact. Locale publication and routing use the neutral pattern on each runtime.

`css.fontFallbacks` emits measured local faces in the shared stylesheet. `images.loader` accepts
`cloudflare` for Cloudflare Images transformations. The Vercel adapter can select public page
paths for native ISR. User-specific data must never enter public regeneration requests.
These options change nothing when absent.

Client navigation supports `prefetchMaxEntries` and `prefetchMaxBytes`. An entry counts while its
fetch is in flight. The byte bound applies to the HTML retained after receipt. A zero value for
either disables speculative requests. Defaults stay at the existing limits. (Since then
`fyrqo/navigation` has one public name more: `dropPrefetched()` lets go of these pages after a
request of the app's own changed something. `refresh()` does that too, and loads the open page
again, which such a request does not always need.)

## Verification

Test server HTML in the same example on both runtimes, node identity in a browser, translations
with shared URL vectors, size limits, font metrics and invalid CSS, native ISR manifests and
the packaged function. Mark hosts as verified only with deployment evidence.
