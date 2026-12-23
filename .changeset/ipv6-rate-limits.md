---
"fyrqo": patch
---

Rate limits count IPv6 addresses by their network, so that a visitor with many addresses has one limit.

Changes (Requests): a rate limit by address counts all IPv6 addresses with the same first 64 bits as one client, on both servers. A home or a server usually has such a network of its own, and got past a limit by sending each request from another address.

**What to do:** where many people share one, set the new `ipv6Prefix` in the rule, up to `128` for each address on its own.
