---
title: Containers & Kubernetes
description: Run the built server in a container as a non-root user on a read-only filesystem, with liveness and readiness probes, graceful shutdown and several replicas on Kubernetes.
section: Deploy
order: 9
---

# Containers & Kubernetes

A built Fyrqo server is one program: a single process on the Rust runtime, and [one per core](#resources) on the
TypeScript runtime unless you set the number. A server in [Duoryn](/docs/duoryn) is a program with Bun, or a Rust server,
beside it. It serves pages, endpoints, static files, probes and metrics on one port, or
the probes and metrics on [a port of their own](#the-admin-port). The build output holds the npm packages it uses, so
an image installs nothing, with [two exceptions](#what-the-build-cannot-copy). Each image below:

- runs as a non-root user (65532, distroless's `nonroot`);
- writes nothing to its own filesystem but [sockets in `/tmp`](#what-the-server-writes), so the root filesystem can be read-only;
- listens on port 3000, or on `$PORT`.

Turn the probes on first. They are off by default:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { health } from 'fyrqo/plugins'

export default defineConfig({ plugins: [health()] })
```

## Dockerfiles

Leave out of the image what the build makes or installs again, and what is secret. `COPY . .` would put your `.env`
files into a layer of the build stage, which stays on the machine that builds and in a build cache you share:

```text title=".dockerignore"
node_modules
dist
.fyrqo
.data
.git
.env*
!.env.example
```

### Bun

The Bun adapter (the default) writes `dist/index.js`, `dist/client/` and `dist/server/`. The npm packages are part
of `index.js`. The few that don't work there are in `dist/node_modules/`
([which ones](#packages-with-files-of-their-own)), so the image needs only `dist`:

```dockerfile title="Dockerfile"
FROM oven/bun:1 AS build
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1-distroless
WORKDIR /app
COPY --from=build /src/dist/ /app/
# No transpiler cache: the root filesystem is read-only.
ENV PORT=3000 BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 BUN_CONFIG_MAX_HTTP_REQUESTS=65336
EXPOSE 3000
USER 65532:65532
CMD ["index.js"]
```

`oven/bun:1-distroless` runs `bun` as its entrypoint, so `CMD` names only the file.

### Node

With `nodeAdapter()`, the build writes everything into `dist/node/`. The build itself still runs on Bun:

```dockerfile title="Dockerfile"
FROM oven/bun:1 AS build
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM gcr.io/distroless/nodejs22-debian13
WORKDIR /app
COPY --from=build /src/dist/node/ /app/
ENV PORT=3000
EXPOSE 3000
USER 65532:65532
CMD ["index.js"]
```

Node 22 is the version the adapter tests run on (see [Support policy](/docs/support#runtimes)).

### Packages with files of their own

Most npm packages become part of the server's one file. Two kinds can't: packages with a native part, such as
`sharp` or `better-sqlite3`, and packages that read files next to their code, such as fonts, a word list or a
`.wasm` file. The build copies them, with everything they need, to `node_modules` next to the server, and names them
at the end:

```text
packages copied next to the server, because a bundle cannot hold them: sharp (37.3 MB with what they need)
native parts among them are for linux x64: build on the kind of machine the server runs on
```

The Dockerfiles above need no change. When you use such a package:

- **Build on the kind of machine that runs the server.** A native part is made for one system, one processor and one C
  library. A package installed on macOS doesn't load in a Linux container, and one installed on Alpine (musl)
  doesn't load on Debian.
- **Copy the whole output**, `node_modules` included. If you build outside the container, a `.dockerignore` with
  `**/node_modules` leaves it out.
- **On Deno**, add `--allow-ffi` for a native part.

### What the build cannot copy

**A package that is only named in a string.** The build follows imports. It can't see a name that is put together or
looked up at run time, such as the target of a `pino` transport or a plugin named in a settings file. Install it in
the image: copy `node_modules` to the folder above the server's, where Bun and Node also look:

```dockerfile title="Dockerfile"
COPY --from=build /src/dist/ /app/
COPY --from=build /src/node_modules/ /node_modules/
```

**The files of a package that is compiled with your app**, because it is linked from another folder (a workspace) or
has JSX or CSS. Its code is in the bundle, the files it reads are not. The build lists it, with "must be installed
where the server runs". Copy the files to where the code looks for them: with `import.meta.url` that is the folder of
`index.js`, with `__dirname` it is still the package's folder in the build stage.

```dockerfile title="Dockerfile"
# packages/db reads new URL('./migrations', import.meta.url)
COPY --from=build /src/packages/db/migrations/ /app/migrations/
```

### Rust

`fyrqo build --runtime rust` with `rustAdapter()` writes a Dockerfile next to the binary. Build the image from
`dist/`:

```bash
fyrqo build --runtime rust
docker build -t shop dist
```

```dockerfile title="dist/Dockerfile"
# Generated by fyrqo. Build from the output directory: docker build -t app dist
FROM gcr.io/distroless/cc-debian12
WORKDIR /app
COPY server/ /app/server/
COPY client/ /app/client/
ENV PORT=3000
EXPOSE 3000
USER 65532:65532
ENTRYPOINT ["/app/server/app"]
```

`rustAdapter({ docker: { image, port, user } })` changes the base image, the port and the user;
`docker: false` writes no Dockerfile.

An app with code that [stays JavaScript](/docs/rust-backend#npm-packages) needs Bun in its image. The Dockerfile then
copies it from `oven/bun:1` (`docker: { bun }` names another image), and `node_modules/` when a package can't be part of
`beside.js`. In a Dockerfile of your own, add:

```dockerfile
COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun
```

Bun makes the image about 160 MB larger. An app whose server code all compiles gets none.

The binary links against the C library of the machine that built it. A binary built on a newer system than the
image fails at start with `GLIBC_… not found`. Debian 12, the image above, has glibc 2.36. To be safe, build inside
the same Debian release:

```dockerfile title="Dockerfile"
FROM rust:1-bookworm AS build
COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM gcr.io/distroless/cc-debian12
WORKDIR /app
COPY --from=build /src/dist/server/ /app/server/
COPY --from=build /src/dist/client/ /app/client/
ENV PORT=3000
EXPOSE 3000
USER 65532:65532
ENTRYPOINT ["/app/server/app"]
```

This assumes `fyrqo.config.ts` sets `backend: { runtime: 'rust' }` and `adapter: rustAdapter()`, so `bun run build`
builds the binary.

### What the server writes

Sockets, in a folder of its own in `/tmp`, when programs run beside each other: a server in Duoryn, a Rust server with code
that stays JavaScript, and an app with `.duo` functions in a program. With a read-only root filesystem, mount an
`emptyDir` at `/tmp` for these.

Nothing else, unless the app asks for it. These options write files, so they need a writable volume:

| Option | Writes to |
| --- | --- |
| `data.files: { driver: 'fs' }` | `data.files.path` (`.data/files`), from the working directory: `/app/.data/files` in the images above |
| `data.kv` or `data.db` with `driver: 'sqlite'` and a `path` | that file and [SQLite's own beside it](/docs/storage#the-files-of-a-sqlite-database), from the working directory (the default, `:memory:`, writes nothing) |
| `profile({ heap: true })` (Rust) | `server/memory-profile.json` when the server stops |
| `server.tls` without a certificate of yours | `.fyrqo/tls/`, the [self-signed one](/docs/deployment#a-self-signed-certificate) |

On a read-only root filesystem, mount a volume at that path.

## Probes

`health()` answers two paths, on every server of Fyrqo's. The details are on
[Deployment](/docs/deployment#health-readiness-and-metrics).

| Probe | Path | 200 | 503 |
| --- | --- | --- | --- |
| liveness | `/_fyrqo/health` | the process serves | shutdown has begun |
| readiness | `/_fyrqo/ready` | `init` in `src/hooks.ts` has finished | before that, after `init` threw until a later try works, while the queue of the app's jobs does not answer, while [`ready`](/docs/deployment#your-own-check-ready) in `src/hooks.ts` fails, and during shutdown |

- **Probes don't wait in the queue.** At the limit of CPU or memory (`server.reserve`), requests wait in a queue, but probes,
  metrics and profiles answer at once. A busy pod is not restarted for being busy. A probe still waits for the page that
  is being made right now, and in the first seconds of a peak for several of them: give it more time than the one second
  that Kubernetes has as the default (`timeoutSeconds`, below).
- **A failed `init` doesn't restart the pod.** The pod stays alive, is not ready, and tries `init` again: after
  1 second, 2, 4 and so on, up to 30. It becomes ready when, say, the database is back. A rollout waits at that pod
  meanwhile. The server's log says why `init` failed, once for each try.

### The admin port

`server.admin` serves the probes, metrics and profile on a second port, and only there: the Service and the ingress
never route to them, so they need no token and no ingress rule to stay private.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { health, metrics } from 'fyrqo/plugins'

export default defineConfig({ plugins: [health(), metrics()], server: { admin: { port: 9000 } } })
```

```yaml
# The container's part of the Deployment below
ports:
  - { name: http, containerPort: 3000 }
  - { name: admin, containerPort: 9000 }
livenessProbe:
  httpGet: { path: /_fyrqo/health, port: admin }
readinessProbe:
  httpGet: { path: /_fyrqo/ready, port: admin }
```

Leave `admin` out of the Service's ports; a Prometheus `PodMonitor` scrapes the pod's `admin` port directly. On port
3000 those paths are then the app's. The admin port is plain HTTP, even when the server serves
[HTTPS](/docs/deployment#https-http2-and-http3) itself, and reads no [PROXY header](/docs/deployment#behind-a-tcp-load-balancer-the-proxy-protocol).

## Graceful shutdown

On `SIGTERM` (or `SIGINT`), both runtimes:

1. stop accepting connections;
2. answer 503 on both probes, and end the connections to the app's channels, each with its `leave`;
3. wait for in-flight requests, answers that are still streamed, `ctx.defer` work, `audit` and `handleError` hooks, and
   running jobs. An event stream of the app's own (`text/event-stream`) may never end, so nothing waits for it;
4. run `onStop`, then send the spans that still wait for the collector (at most `telemetry({ stopTimeout })` ms, 2000);
5. close what is left, and exit.

All of it takes at most `server.shutdown.timeout` ms (10000). Step 3 ends a second before that (at half of a timeout
below two seconds): jobs that didn't finish then go back to the queue, and `onStop` has the time that is left.

A signal that comes again changes nothing: what is in flight still finishes. So it doesn't matter whether your service
manager signals one process or all of them (systemd does by default), or signals twice. Only at a terminal does a
second Ctrl+C end the server at once, with exit code 130. A signal while the server still starts ends it too, with exit
code 0: it doesn't wait for `onStart`.

Kubernetes sends `SIGTERM` while the pod's endpoints are still being removed from Services. For a few seconds,
new connections can still arrive, and the server has already stopped accepting them. A `preStop` sleep keeps the
server serving until traffic has moved. Size `terminationGracePeriodSeconds` to cover the sleep, the shutdown
timeout and a margin:

```text
terminationGracePeriodSeconds (30) > preStop sleep (5) + server.shutdown.timeout (10)
```

The `sleep` action needs Kubernetes 1.30 or later. Distroless images have no shell, so an `exec` of `sleep` can't
replace it.

## Kubernetes

A Deployment and its Service. Every value the server reads comes from the defaults above: port 3000, the probe
paths, user 65532 and the 10-second shutdown.

```yaml title="k8s/shop.yaml"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: shop
spec:
  replicas: 2
  selector:
    matchLabels: { app: shop }
  template:
    metadata:
      labels: { app: shop }
    spec:
      terminationGracePeriodSeconds: 30
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532
        runAsGroup: 65532
        seccompProfile: { type: RuntimeDefault }
      containers:
        - name: app
          image: registry.example.com/shop:1.0.0
          ports:
            - { name: http, containerPort: 3000 }
          env:
            - { name: FYRQO_WORKERS, value: "1" }
            - name: SESSION_SECRET
              valueFrom: { secretKeyRef: { name: shop, key: session-secret } }
          resources:
            requests: { cpu: "1", memory: 256Mi }
            limits: { memory: 512Mi }
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: [ALL] }
          livenessProbe:
            httpGet: { path: /_fyrqo/health, port: http }
            periodSeconds: 10
            timeoutSeconds: 5
          readinessProbe:
            httpGet: { path: /_fyrqo/ready, port: http }
            periodSeconds: 5
            timeoutSeconds: 5
          lifecycle:
            preStop:
              sleep: { seconds: 5 }
---
apiVersion: v1
kind: Service
metadata:
  name: shop
spec:
  selector: { app: shop }
  ports:
    - { name: http, port: 80, targetPort: http }
```

An ingress in front of the Service ends HTTPS and tells the server who the visitor is in headers, which the server
reads when you say so:

```ts title="fyrqo.config.ts"
export default defineConfig({ server: { trustProxy: 1 } })
```

Count a load balancer before the ingress too. Without this setting, rate limits count all visitors as one, `ctx.url`
says `http:`, and older browsers cannot post your forms: [Forwarded request headers](/docs/deployment#forwarded-request-headers).

### While a release rolls out

During a rolling update both releases answer. A page of one names style sheets and scripts that the pods of the other
don't have. A visitor whose requests reach both gets a page without its styles, or with buttons that do nothing, until
the next load. There are two ways around it:

- **Keep a visitor on one pod:** `sessionAffinity: ClientIP` in the `spec` of the Service. An ingress that sends its
  requests to the pods by itself needs its own setting for that, usually a cookie.
- **Serve `/_fyrqo/` from a storage that keeps the files of the last releases,** such as a bucket behind your CDN. Every
  name has a hash of the content, so the files of two releases can lie side by side.

A file that a pod doesn't have is a 404 with `Cache-Control: no-store`, so no cache in front of the app keeps it.

### Resources

The requests above are examples, not measurements. Measure your app instead: turn on
[`profile()`](/docs/deployment#memory-profiles), put it under load, and read `rss` and `peakRss` from
`/_fyrqo/profile`. Set the memory request to what it uses under load, and the limit above its peak.

**Workers.** `server.workers: 'auto'` uses every core the process may use:

- **Rust:** a thread per core. The count follows the container's CPU limit.
- **TypeScript:** a process per core, sharing the port. Each process loads the app and uses its own memory.

On Linux with cgroup v2, the TypeScript and Rust servers check the visible CPU quotas at startup.
The tightest readable quota limits the CPU time used to calculate `server.reserve`. For a pod
limited to 500 millicores, using 250 millicores counts as 50% of its allocation. Worker counts
remain whole numbers. If the quota files are unavailable, the runtime's CPU count applies. The memory limit of the
container counts too: from 90% of it new requests wait, so that those that run can end before the system stops the
container. Files that the system keeps in the memory are not counted.

Without a CPU limit, a pod may see every core of the node. Set `FYRQO_WORKERS` to the CPU you request, as above, so
the count doesn't depend on the node. On the TypeScript runtime, `1` with more replicas is the simplest choice:
memory per pod stays predictable, and each pod's state (below) stays in one process.

### Scaling out

More replicas are plain Deployment scaling, and a HorizontalPodAutoscaler works as with any HTTP server:

```yaml title="k8s/shop-hpa.yaml"
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: shop
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: shop }
  minReplicas: 2
  maxReplicas: 10
  metrics:
    - type: Resource
      resource: { name: cpu, target: { type: Utilization, averageUtilization: 70 } }
```

What isn't shared is state the server keeps in memory. Pages, endpoints, cookies and the default cookie sessions
work on any replica, as long as every replica has the same `SESSION_SECRET`. The rest lives in one process each:

| State | With several replicas | To share it |
| --- | --- | --- |
| response cache (`revalidate`) | each replica renders and caches its own copy; `revalidatePath` clears the copy of the replica that ran it | a [store of your own](/docs/rendering#where-the-cache-lives) |
| `ctx.kv` (`memory`) | each replica has its own values | `drivers.kv` in `src/hooks.ts`: [a driver of your own](/docs/storage#your-own-driver) for a store every replica reaches |
| rate limits | each replica counts on its own, so a client gets up to `limit` requests on each replica | the same `drivers.kv` |
| idempotency keys | a retry that lands on another replica runs again | the same `drivers.kv` |
| sessions with `store: 'kv'` | a session exists on one replica only | the same `drivers.kv`, or the default cookie sessions, which need nothing |
| webhook deliveries seen by `verifyWebhook()` | a copy that lands on another replica passes | the same `drivers.kv`, and `store: ctx.kv` in the call |
| realtime channels | a message reaches the clients of its own replica only | `drivers.pubsub`, a broker every replica shares ([across instances](/docs/realtime#across-instances)) |
| `app` stores | each replica has its own copy | `sync: true` and `drivers.pubsub` ([across server instances](/docs/state-management#across-server-instances)) |
| jobs (`memory` driver) | each replica runs its own queue and its own schedules, so a schedule runs once per replica | `jobs.driver: 'database'` on a database every replica shares (`drivers.db`), or [a queue of your own](/docs/jobs#drivers) |

`sqlite` is shared by the processes of one pod (a file), not by pods. Kubernetes volumes that several pods write to
at once are not a place for SQLite. Fyrqo has the interfaces for a network store (Postgres, Redis, …), and no driver
for one: write it over the client you use, or take a package's. `drivers` works on the TypeScript servers. The Rust
server takes [a driver written in Rust](/docs/storage#on-the-rust-runtime).

Splitting HTTP from jobs works on Kubernetes as two Deployments of the same image: one with `--jobs off`
(`FYRQO_JOBS=off`) for HTTP, and one with `--jobs only` for the jobs. See
[Where jobs run](/docs/jobs#where-jobs-run).

### Metrics

With `metrics()`, Prometheus scrapes `/_fyrqo/metrics` on the same port. Set `FYRQO_METRICS_TOKEN`, or
block the path at the ingress, so it isn't public, or serve it on [the admin port](#the-admin-port). See [Deployment](/docs/deployment#health-readiness-and-metrics).
