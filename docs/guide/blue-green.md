---
title: Blue-green deployments
description: Inspect named app budgets, restrict CPU and memory, and coordinate two prepared release slots with a trusted host driver.
section: Deploy
order: 12
---

# Blue-green deployments

Use this opt-in workflow for a [named app](/docs/services) with a prepared production target.
Start with a plan. No deployment work runs during a normal build. Your infrastructure operator
supplies the control program described below. A target name alone cannot provision a host.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  resources: { usage: '90%' },
  deploy: { strategy: 'blue-green', target: 'production', state: 'shared' },
  services: {
    web: { routes: { exclude: ['/api'] } },
    api: { routes: { include: ['/api'] }, resources: { workers: 1, usage: '95%' } },
    tools: { deploy: false },
  },
})
```

```sh
fyrqo config diff web api
fyrqo resources api --json
fyrqo deploy plan --all --json
fyrqo deploy doctor api
fyrqo deploy apply api --release "$(git rev-parse HEAD)"
fyrqo deploy status api
fyrqo deploy logs api
fyrqo deploy verify api
fyrqo deploy rollback api
```

Use the complete Git revision whose immutable build has already been staged by CI.
`plan` resolves settings without contacting the target. `doctor` and `status` inspect its active
release. `verify` requires the target to report healthy. `logs` prints the latest transaction phases.
`cleanup` asks the operator to prune releases respecting `retain` and assets still in use.
Choose names explicitly, a `defaultService`, or `--all`. Unattended changes across several apps require
an explicit selection. `--all --parallel=2` permits two independent transactions. Each release commits
separately. A failed app does not roll back another.

## Resource controls

Omitting `resources` preserves existing worker and CPU reserve settings. Choose each limit independently.
A percentage refers to the enclosing allocation on the machine running the command. A container can
have no configured limit. Inspect the reported capacity before choosing percentages.

| Setting | CLI | Meaning |
| --- | --- | --- |
| `usage` | `--usage=95%` | How full the CPU and the memory of the allocation may be before new requests wait. `full` (100%) removes this limit and `inherit` uses the configured `server.reserve` |
| `cpu` | `--cpu=1.5` | CPU time in cores, a percentage, or `full` |
| `cpuSet` | `--cpu-set=0,2-3` | Allowed logical CPUs |
| `memory` | `--memory=2GiB` | Process tree memory ceiling, percentage, or `full` |
| `workers` | `--workers=2` | Server processes or threads. Use `auto` for runtime sizing |
| `buildJobs` | `--build-jobs=1` | Bound image encoder and Cargo concurrency per build |
| `tasks` | `--tasks=96` | OS tasks including threads |
| `swap` | `--swap=off` | Off, size or `full` |
| `readRate`, `writeRate` | `--read-rate=20MiB/s`, `--write-rate=10MiB/s` | Device throughput for the project path |
| `readIops`, `writeIops` | `--read-iops=500`, `--write-iops=200` | Device operations per second |
| `disk` | `--disk=10GiB` | Writable storage quota on a capable deployment target |
| `ingressRate`, `egressRate` | `--ingress-rate=1MB/s`, `--egress-rate=1MB/s` | Bandwidth on a capable deployment target |

Use decimal KB, MB, GB and TB or binary KiB, MiB, GiB and TiB. A service can override global
`FYRQO_RESOURCE_MEMORY` through `FYRQO_SERVICE_api_MEMORY`. CLI values win. Use uppercase snake case
for other field names. Existing server flags such as `FYRQO_WORKERS` still apply at startup.

`fyrqo start` applies the service's host limits. For local `dev`, `preview` and `build`, explicit
limit flags restrict the whole command. A Linux user systemd scope is required for these limits.
An unsupported ceiling stops the command. Preview keeps its usual listener restrictions.
A server launched directly by an adapter or a Rust binary relies on its supervisor for hard limits.
Use `--usage` and `--workers` on the built server for admission and concurrency.

The memory target becomes a systemd pressure threshold when paired with a hard memory limit.
The disk target is a planning estimate from the filesystem. Hard storage quotas, container budgets,
network shaping and the combined budget for overlapping slots must be enforced by the target.
See [Linux resource controls](https://docs.kernel.org/admin-guide/cgroup-v2.html) and
[Kubernetes ephemeral storage](https://kubernetes.io/docs/concepts/storage/ephemeral-storage/).

## Operator contract

Run under an unprivileged deployment account on the target or through a verified SSH connection.
Keep `FYRQO_DEPLOY_HOME` outside the checkout. Each directory
`$FYRQO_DEPLOY_HOME/<target>/<service>` holds a trusted executable named `control` and private
journal files. Restrict write access to the operator. Each call executes `control <phase> <json>`
directly. Do not pass credentials in either argument. Use the host's credential store.

The JSON plan includes `version: 1`, service, target, state, isolation, runtime, resources, timeout,
successes, drainTimeout, stopTimeout (the app's `server.shutdown.timeout`) and retain. A change adds
a unique id, the next ownership generation,
from/to slots, revision, previous revision and the verified digest after checking the release.
Return a single JSON object on stdout with `ok: true`, `version: 1`, the exact service name
and the change id when present. Return a nonzero exit code for failures. The driver must enforce
the service identity, prevent stale generations, and make retries of an id and phase safe.

| Phase | Required target behaviour and extra reply fields |
| --- | --- |
| `inspect` | Report `slot` (blue or green), `revision`, optional `previous`, integer `generation` and `healthy` |
| `check` | Verify the signed CI artifact and commit, compatible migrations, dormant startup and budget for both slots. Echo `revision`, return `digest` as sha256 with 64 lowercase hex digits, and true for `provenance`, `compatible`, `standby` and `capacity` |
| `stage` | Prepare the verified artifact without granting ownership or consuming jobs |
| `attest` | For protected targets, verify fresh evidence and return `verified`, `isolation`, `digest` and `nonce` matching the change id |
| `warm`, `probe` | Initialize the candidate, then report its `revision`, `ready`, `backend` and `workers` booleans for the app, proxy and all workers |
| `sync` | For transfer mode, stream the snapshot directly between authenticated peers |
| `freeze` | Pause old owners and finish outstanding mutations. Return `fenced: true`, the new `generation` and the last `sequence` for transfer mode |
| `seal` | For transfer mode, apply final changes and acknowledge matching `sequence`, `validated: true` and `durable: true` |
| `route`, `promote` | Report the actual `slot`, `generation` and `revision` for `route`. Switch traffic with a generation check for `promote` |
| `activate` | Grant only the new instance write ownership. Report `owner` and `generation` |
| `verify` | Verify live `revision` and `healthy` |
| `drain` | Wait for requests, jobs and streams of the old release to finish and report `idle`. Behind the built-in proxy it has no connection left by then, and with `runtime.json` its unit has stopped: report `idle` then too |
| `abort` | Restore the old owner after a confirmed pre-switch failure. Report `staged` when the candidate should stop |
| `cleanup` | Keep active and rollback artifacts, durable state and old fingerprinted files needed by open browser tabs |

An optional operator file `runtime.json` starts and stops preconfigured slots. For example,
`{"provider":"systemd","blue":"api-blue","green":"api-green"}` names two user units.
Use `docker` or `podman` for existing containers, or `kubernetes` with a namespace and positive
replicas for two existing Deployments. Behind the [built-in proxy](#built-in-tcp-proxy) the old unit is
[told to stop](#connections-to-the-old-release) once the new release is verified, so its server has to finish
its requests on `SIGTERM`, as Fyrqo's does. Without that proxy it is stopped when `drain` has reported `idle`.
Give a systemd unit (`TimeoutStopSec`) and pods (`terminationGracePeriodSeconds`) more time for their stop than
`server.shutdown.timeout`. For containers Fyrqo does that itself (`docker stop -t`).
The operator still prepares the verified version, applies
resource constraints, supplies health checks and manages ownership. Go, Python and other servers can
use the same lifecycle through the operator. Their builds remain external.

## Built-in TCP proxy

Run a persistent Fyrqo proxy per service. This example uses three loopback ports. Set
`listen: { host: '0.0.0.0', port: 8443 }` only if clients should reach it directly and both
backends provide the intended transport security.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  deploy: { target: 'production', state: 'shared' },
  services: {
    api: {
      deploy: {
        proxy: { listen: 8080, blue: 8081, green: 8082 },
        peers: true,
      },
    },
  },
})
```

Start the initial backend, enroll its immutable revision and generation with the operator and run
`fyrqo deploy proxy api` under a supervisor. Keep this process running independently of both releases.
Run `fyrqo deploy apply api --release <revision>` in a separate process. Use `deploy status api`
to compare the operator's active owner with the actual route and connection counts for both slots.
Omit `proxy` or set it to `false` for operator-managed routing. Each endpoint takes a port or an
object with a numeric IP `host` and a `port`. Configure `maxConnections`, `connectTimeout` and
`idleTimeout` in the same object as `listen`. Durations are milliseconds. The connection timeout
inherits the readiness timeout. Long-lived streams have no proxy idle timeout unless configured.

The proxy forwards bytes with backpressure, including TLS, HTTP, SSE and WebSockets. Keep backend
ports private. New TCP connections follow the committed route. HTTP keep-alive and multiplexed
requests on an existing connection remain on their original slot. The proxy will neither replay writes
nor fall back to an unfenced writer when a backend fails.

### Connections to the old release

They end in this order, so that no client holds a deployment. All of it takes at most `deploy.drainTimeout`
(10 seconds):

1. With `runtime.json` the old unit is told to stop once the new release is verified. A Fyrqo server
   finishes its requests, closes idle connections and sends the clients of channels away.
   They connect again through the proxy, to the new release. Without `runtime.json`, do the same from your
   control program or in the `retire` phase of the [application handoff](#application-handoff).
2. The proxy closes the rest: a slow download, a stream without an end, a client that reads nothing. The
   deployment ends well, and says how many connections that were. `deploy logs` has the number too (`closed`).

A server that is told to stop ends everything after its own [`server.shutdown.timeout`](/docs/containers#graceful-shutdown).
So where `deploy.drainTimeout` is longer, for uploads and downloads that take their time, the unit is told later, by
the difference. Set both to the same value, and it is told at once.

### Visitors' addresses

The proxy adds no headers, so the app sees the proxy's address for every visitor. `rateLimit` then counts all of
them as one, so a single visitor can use up everybody's limit, and access logs and audit events don't tell them
apart. `fyrqo deploy proxy` warns when it starts and the app has limits. Let something in front of the proxy name
the visitors:

- an HTTP proxy or load balancer that sets `X-Forwarded-For`, with `server.trustProxy: 1`. Fyrqo's proxy does not count.
- a TCP load balancer that speaks the [PROXY protocol](/docs/deployment#behind-a-tcp-load-balancer-the-proxy-protocol),
  with `server.proxyProtocol: true`. Its header passes through to the app.

Without either, clients can write the forwarded headers themselves: never trust them then.

Keep the service profile private (mode `0700`). A separate `proxy.sock` accepts local management
requests. The proxy checks the prior slot, revision and generation, persists `route.json` before
acknowledging a change and rejects stale updates. An interruption after promotion requires recovery
against the actual route. Restart checks the stored route against the operator and the journal.
A single proxy process is a single point of failure. Availability across host failures needs
redundant infrastructure and a shared ownership authority.

During proxy shutdown the listener stops accepting connections and established connections
have up to `drainTimeout` to finish. At the deadline the proxy closes remaining sockets.
Use a supervisor to keep the proxy alive across backend changes. A second process refuses
to replace a live control socket. On restart it can reclaim a refused socket only if the file
still identifies the same socket.

## Application handoff

Set `deploy.peers: true` for direct notifications to both instances. The operator exposes private
Unix sockets `blue.sock` and `green.sock` in the service profile. Bind-mount only the individual
socket when crossing container boundaries. Keep deployment permissions and the management socket
away from the app. Expose neither listener on a public route. The apps choose the data, transport,
authentication, schema and compatibility policy for their own peer channel.

The TypeScript helper accepts a Web Request on that private listener. Supply your own authorization
and lifecycle callbacks. The following factory can be used with Bun, Node or Deno request handlers.

```ts
import { defineDeploymentPeer, type DeploymentEvent, type DeploymentReport } from 'fyrqo/server'

export function peer(
  slot: 'blue' | 'green',
  authorize: (request: Request) => Promise<boolean>,
  handle: (event: Readonly<DeploymentEvent>, signal: AbortSignal) => Promise<DeploymentReport>,
) {
  return defineDeploymentPeer({ service: 'api', slot, authorize, handle })
}
```

Rust, Go, Python and other servers can implement the same private `POST /deployment` contract.
Use JSON with a Content-Length of at most 4096 bytes in each direction. The request contains
`version: 1`, `service`, `id`, `generation`, `slot`, `peer`, `role` (source or candidate), `state`,
`phase`, `previous` and the candidate `revision`. A successful reply echoes version, service, id,
generation, slot and phase with `ok: true` and the fields below. Reject stale generations and
deduplicate by id, generation and phase. Repeated drain requests report current counts.

| Phase | Recipient and responsibility |
| --- | --- |
| `prepare` | Both, source first. Check compatibility, identify the peer and agree on what to transfer. |
| `sync` | Both, in transfer mode. Move a snapshot directly while the source still serves. |
| `freeze` | Source. Stop new writes and finish outstanding mutations. In transfer mode return the final `sequence`. The operator then fences the old owner. |
| `seal` | Candidate in transfer mode. Apply the final delta and report matching `sequence`, `durable: true` and `validated: true`. |
| `armed` | Candidate. Return `ready: true` only when it can serve traffic safely, including the interval before activation. |
| `activate` | Candidate. The route has switched and the operator has granted exclusive ownership. Resume writes and scheduled work. |
| `retire` | Source. Stop accepting new work, retire persistent connections and finish pending requests and transfers. |
| `drain` | Source. Return `pending: { requests, jobs, transfers }` with nonnegative integer counts. All three must reach zero before checking proxy connections and operator idleness. |
| `abort` | Source after a failed preparation and confirmed restoration by the operator. Resume normal processing. |

The source must keep refusing new work once it reports zero pending requests, jobs and transfers.
The controller saves this acknowledgement before allowing the operator to stop the old app.
After an interruption, `deploy recover` checks the actual release and generation, verifies ownership
and health, and repeats the proxy and operator checks even if the drained app is already offline.

With peers enabled, the app supplies snapshot and delta acknowledgements in place of operator
`sync` and `seal`. The operator still enforces fencing and activation. For uninterrupted writes
use a compatible shared store or a bounded durable admission queue while ownership changes.
The application and the proxy share the drain deadline. The operator's `drain` comes after them, with
the time of every phase (`deploy.readiness.timeout`). The last reported counts are available in `deploy logs` and `deploy status` once a drain
finishes or fails. An application that still reports pending work at the deadline leaves the old instance
available for inspection and blocks a new deployment.
Recover the same transaction after resolving the outstanding work. Never force a stale instance
back into service just because it still accepts connections.

## Failure recovery and state

Use shared durable sessions, queues and storage. Keep database changes compatible across both
versions. Move exclusive jobs and consumers out of automatic startup. Give reconnecting clients
a chance to resume WebSockets and replay retained SSE events. No proxy can move an open socket
between server processes.

`state: 'transfer'` requires one worker. A private peer can use `defineDeploymentState` from
`fyrqo/server` to validate and stream a snapshot or delta into a private transaction. Native Rust
peers can use `fyrqo_server::deployment::Checkpoint::restore` on a blocking worker. Checkpoint metadata
carries version, generation, base sequence (null for a snapshot), final sequence and exact byte count.
Authenticate peers and authorize the generation before restoring. Verify the base again at commit.
Keep all state off the public listener. The app supplies serialization, the durable journal and
actual fencing. A write pause may be needed during final synchronization.

On interruption check `deploy status` and `deploy logs`. Confirm no transaction is running before
removing a stale lock. Run `fyrqo deploy recover api` to reconcile with the actual route.
Rollback prepares the previous artifact with current state through the same procedure.

For `sev-snp` or `confidential-container`, the dedicated operator must verify the hardware chain,
fresh challenge, minimum firmware level, launch policy and exact workload before releasing keys or
transferring state. Keep the verifier and TLS termination inside the appropriate trust boundary.
Use the [Confidential Containers policy guide](https://confidentialcontainers.org/docs/attestation/policies/).
Fyrqo checks the operator's receipt. Hardware provisioning and evidence verification belong to the
operator. The standard runtime launcher refuses these modes.
