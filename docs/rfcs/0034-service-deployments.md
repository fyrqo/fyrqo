# RFC 0034: Isolated app configuration, capacity and blue-green releases

- Start date: 2026-12-21
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)

## Summary

Resolve options for each app once. Use the same options to plan a build, start the result and switch
between two verified releases. Existing projects need no deployment provider.

## Motivation

A shallow override loses sibling settings. An inherited plugin can appear twice in the server bundle.
A worker count alone cannot bound CPU time, storage or the cost of two simultaneous releases.

## Detailed design

1. Apply framework defaults under project settings, the start file, the named block, deployment
   environment and selected CLI flags in that order. Keep the registry, generated paths and workspace
   selection outside inheritance. Allow opting out of all or selected defaults. Replace lists, merge
   option fields and select plugins by name at build time, including types and native plugins.
2. Resolve utilization against effective CPU quotas, affinity, memory ceilings and quota-backed
   writable paths. Distinguish targets from enforceable ceilings. Decline unsupported ceilings before
   starting work. Preserve configured admission control on apps without new settings.
3. Keep platform operations outside the request handler. Verify an immutable release, prepare a
   dormant candidate, verify health, transfer ownership, switch, observe, drain and retain rollback
   assets. Serialize by target and service. Reconcile uncertain actions before retrying them.
4. Require compatible shared stores or a versioned application checkpoint with fenced writers.
   Never put snapshot data, credentials or private configuration into public assets or status output.
   Confidential targets need fresh independently verified workload identity before secret release.

5. Allow a service to run an independent TCP proxy. Pin each connection to its original slot,
   record changes durably by generation and verify the live route before granting ownership.
   Let app-defined private handlers negotiate and transfer state, acknowledge activation and
   report remaining work. Wait for that before stopping a slot. A slot that stops sends the clients
   of channels to the new one, and the proxy closes what is left after the drain timeout.

## Cost

No new browser dependencies. Measure bounded service selection, build concurrency, peak memory,
server throughput, deployment overlap and recovery under failure. Exercise TS and Rust together.

## Alternatives

Running a second ordinary server can duplicate scheduled work. Copying a live process heap cannot
carry portable application state between executables. Use explicit ownership and versioned records.

## Adoption

Opt in per service. Review existing nested options that relied on replacing an entire group and use
an inheritance exclusion where appropriate. Keep host provisioning and policy enrollment separate
from application deployment. Require real provider tests before advertising production support.
