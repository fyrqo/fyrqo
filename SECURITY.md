# Security policy

## Supported versions

Before 1.0, only the latest `0.x` minor receives security fixes. After 1.0, each major is supported for 18 months.

## Reporting a vulnerability

**Do not open a public issue.** Use [GitHub private vulnerability reporting](https://github.com/fyrqo/fyrqo/security/advisories/new) or email security@fyrqo.com.

You'll get an acknowledgement within 3 working days and a fix or mitigation plan within 14 days for confirmed issues. We credit reporters in the advisory unless you prefer otherwise.

## Scope highlights

- HTML escaping in the SSR runtime (`packages/fyrqo/src/server/runtime.ts`, and `crates/fyrqo/src/html.rs` for the Rust runtime)
- Island prop serialization (`data-p`) and the inlined loader
- Form actions: the cross-site `Origin` check
- Path traversal in the static file serving of the adapters and dev server
