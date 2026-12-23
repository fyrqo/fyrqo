# RFC 0040: Negotiated entry paths and country preferences

- Start date: 2026-12-22
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Motivation

A site may negotiate only selected entry pages while keeping its source language at
unprefixed URLs. A visitor may approve saving a successful regional suggestion, even
when it selects the source language. Publication and consent are independent choices.

## Design

1. In `prefix-except-source` mode, `neutralPaths` selects exact paths and wildcard rules.
   Omission keeps the root as the only neutral page. An empty list makes every
   unprefixed URL explicit. Exclusions, published languages and explicit URL prefixes
   remain authoritative.
2. Return the detector in `LocaleResolution.matched`. Both runtimes share resolution
   fixtures covering URL, cookie, country, header and fallback results.
3. Leave `persistCountry` off unless enabled. The host supplies trusted country metadata
   and can veto a write per request. The page response may remember a country match on
   a document GET only after a successful HTML response or the selected redirect. Keep
   valid choices, explicit response cookies, cookie settings and cache isolation intact.
4. Keep `localeRedirect` read-only. Add `localeHandler` for deployments that can inspect
   the forwarded asset response. Generate that same handler in optional Worker source
   and the Cloudflare Pages static adapter output. Bind only the concrete eligible pages
   of the selected app and reject collisions or rule overflow.

## Verification

Shared vectors cover translated paths, query preservation, exclusions and publication.
Both HTTP runtimes test initial visits and returning readers. Static-adapter tests run
the produced Worker with an asset binding and verify explicit consent decisions.
