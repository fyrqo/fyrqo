# Security policy

## Supported versions

Before 1.0, only the latest `0.x` minor receives security fixes. From 1.0, each major gets 18 months of long-term
support with security fixes. The [support policy](https://www.fyrqo.com/docs/support) has the details, and the
runtimes each release is tested on.

## Reporting a vulnerability

**Do not open a public issue.** Use [GitHub private vulnerability reporting](https://github.com/fyrqo/fyrqo/security/advisories/new) or email security@fyrqo.com.

| Step | Target |
| --- | --- |
| Acknowledgement of a report | 2 business days |
| Fix or mitigation of a critical issue | 7 days |
| Disclosure | a GitHub security advisory, with a CVE id on request |

We credit reporters in the advisory unless you prefer otherwise.

## Scope highlights

- HTML escaping in the SSR runtime (`packages/fyrqo/src/server/runtime.ts`, and `crates/fyrqo/src/html.rs` for the Rust runtime)
- Island prop serialization (`data-p`) and the inlined loader
- Form actions: the cross-site `Origin` check
- Path traversal in the static file serving of the adapters and dev server
