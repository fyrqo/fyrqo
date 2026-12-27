/**
 * The operations pages say what the code does (RFC 0018): the Dockerfiles and Kubernetes manifests of
 * docs/guide/containers.md use the port, probe paths, user and shutdown timeout the servers use, the Rust one is
 * the Dockerfile the adapter writes, the messages about packages are the build's, and the YAML parses;
 * docs/guide/support.md names the runtime versions CI tests, and SECURITY.md the same response targets. Nothing here
 * builds an image or talks to a cluster: no Docker or Kubernetes runs in CI.
 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dockerfile } from '../packages/fyrqo/src/adapters/rust/index.ts'
import { oldBun } from '../packages/fyrqo/src/cli/bun-version.ts'
import { packageNotes } from '../packages/fyrqo/src/cli/server-packages.ts'
import {
  ENV_WORKERS,
  HEALTH_PATH,
  READY_PATH,
  RUST_BINARY,
  RUST_DOCKER_IMAGE,
  RUST_DOCKER_USER,
  SERVER_PORT,
  SHUTDOWN_TIMEOUT,
} from '../packages/fyrqo/src/config/defaults.ts'
import { FEATURE_PACKAGES, isFeature } from '../packages/fyrqo/src/config/packages.ts'
import { oldestVersion } from './oldest-bun.ts'

const ROOT = join(import.meta.dir, '..')
const containers = readFileSync(join(ROOT, 'docs', 'guide', 'containers.md'), 'utf8')
const airGapped = readFileSync(join(ROOT, 'docs', 'guide', 'air-gapped.md'), 'utf8')
const support = readFileSync(join(ROOT, 'docs', 'guide', 'support.md'), 'utf8')
const security = readFileSync(join(ROOT, 'SECURITY.md'), 'utf8')
const manifest = (): unknown =>
  JSON.parse(readFileSync(join(ROOT, 'packages', 'fyrqo', 'package.json'), 'utf8'))

/** The fenced blocks of a page in one language, by their `title`. */
function blocks(page: string, lang: string): { title: string; code: string }[] {
  return [...page.matchAll(/^```(\w+)(?: title="([^"]*)")?\n([\s\S]*?)^```$/gm)]
    .filter((m) => m[1] === lang)
    .map((m) => ({ title: m[2] ?? '', code: m[3] ?? '' }))
}

/** The instructions of a Dockerfile's last stage (the image that runs), comments left out. */
const finalStage = (code: string): string[] => {
  const lines = code.trim().split('\n')
  const from = lines.map((l) => l.startsWith('FROM ')).lastIndexOf(true)
  return lines.slice(from).filter((l) => l && !l.startsWith('#'))
}

test('every Dockerfile runs the server as the non-root user, on the default port', () => {
  // The others are lines to add to one of these.
  const files = blocks(containers, 'dockerfile').filter(({ code }) => code.includes('FROM '))
  expect(files.length).toBe(4)
  for (const { code } of files) {
    const stage = finalStage(code)
    expect(stage).toContain(`USER ${RUST_DOCKER_USER}`)
    expect(stage).toContain(`EXPOSE ${SERVER_PORT}`)
    expect(stage.some((l) => l.startsWith('ENV ') && l.includes(`PORT=${SERVER_PORT}`))).toBe(true)
    const run = stage.findIndex((l) => /^(?:CMD|ENTRYPOINT) /.test(l))
    expect(run).toBeGreaterThan(stage.indexOf(`USER ${RUST_DOCKER_USER}`))
    // A build stage installs from the lockfile and runs the app's own build script.
    if (code.includes(' AS build'))
      expect(code).toMatch(/RUN bun install --frozen-lockfile\n[\s\S]*RUN bun run build\n/)
  }
})

test('the guide quotes what a build says about packages that a bundle cannot hold', () => {
  const machine = `${process.platform} ${process.arch}`
  const [copied = '', native = '', left = ''] = packageNotes({
    copied: ['sharp'],
    bytes: 37.3 * 1024 * 1024,
    native: true,
    left: ['db'],
  })
  expect(containers).toContain(copied)
  expect(containers).toContain(native.replace(machine, 'linux x64'))
  const phrase = 'must be installed where the server runs'
  expect(left).toContain(phrase)
  expect(containers.replace(/\s+/g, ' ')).toContain(phrase)
})

test('the TS Dockerfiles copy what the Bun and Node adapters write', () => {
  const [bun, node] = blocks(containers, 'dockerfile')
  // `bunAdapter()`: dist/index.js next to dist/client and dist/server; `nodeAdapter()`: all of it in dist/node.
  expect(finalStage(bun?.code ?? '')).toEqual(
    expect.arrayContaining(['COPY --from=build /src/dist/ /app/', 'CMD ["index.js"]']),
  )
  expect(finalStage(node?.code ?? '')).toEqual(
    expect.arrayContaining(['COPY --from=build /src/dist/node/ /app/', 'CMD ["index.js"]']),
  )
})

test('the Rust Dockerfile is the one the adapter writes, and the multi-stage one runs the same image', () => {
  const generated = dockerfile(RUST_BINARY, RUST_DOCKER_IMAGE, SERVER_PORT)
  const files = blocks(containers, 'dockerfile')
  expect(files.find((f) => f.title === 'dist/Dockerfile')?.code).toBe(generated)
  const staged = files.at(-1)?.code ?? ''
  expect(finalStage(staged).map((l) => l.replace('COPY --from=build /src/dist/', 'COPY '))).toEqual(
    finalStage(generated),
  )
})

/** The value at `path` in parsed YAML or JSON, `undefined` where the path doesn't lead. */
function at(value: unknown, ...path: (string | number)[]): unknown {
  let v = value
  for (const key of path) v = typeof v === 'object' && v !== null ? Reflect.get(v, key) : undefined
  return v
}

test('the Kubernetes manifests parse and use the real port, probes, user and shutdown timeout', () => {
  const all = blocks(containers, 'yaml').flatMap(({ code }): unknown[] => {
    const parsed: unknown = Bun.YAML.parse(code)
    return Array.isArray(parsed) ? parsed : [parsed]
  })
  const docs = all.filter((d) => at(d, 'kind') !== undefined)
  // The admin-port example, a container's part: the probes on the `admin` port.
  const parts = all.filter((d) => at(d, 'kind') === undefined)
  expect(parts.map((d) => at(d, 'livenessProbe', 'httpGet'))).toEqual([
    { path: HEALTH_PATH, port: 'admin' },
  ])
  expect(parts.map((d) => at(d, 'readinessProbe', 'httpGet'))).toEqual([
    { path: READY_PATH, port: 'admin' },
  ])
  expect(docs.map((d) => at(d, 'kind'))).toEqual([
    'Deployment',
    'Service',
    'HorizontalPodAutoscaler',
  ])
  const [deployment, service, hpa] = docs
  const pod = at(deployment, 'spec', 'template', 'spec')
  const container = at(pod, 'containers', 0)
  expect(at(container, 'ports', 0)).toEqual({ name: 'http', containerPort: SERVER_PORT })
  expect(at(container, 'livenessProbe', 'httpGet')).toEqual({ path: HEALTH_PATH, port: 'http' })
  expect(at(container, 'readinessProbe', 'httpGet')).toEqual({ path: READY_PATH, port: 'http' })
  const [uid, gid] = RUST_DOCKER_USER.split(':').map(Number)
  expect(at(pod, 'securityContext')).toMatchObject({
    runAsNonRoot: true,
    runAsUser: uid,
    runAsGroup: gid,
  })
  expect(at(container, 'securityContext', 'readOnlyRootFilesystem')).toBe(true)
  expect(at(container, 'env', 0, 'name')).toBe(ENV_WORKERS)
  // The pod gets the preStop sleep and the whole shutdown timeout before Kubernetes kills it.
  const sleep = Number(at(container, 'lifecycle', 'preStop', 'sleep', 'seconds'))
  const grace = Number(at(pod, 'terminationGracePeriodSeconds'))
  expect(grace).toBeGreaterThan(sleep + SHUTDOWN_TIMEOUT / 1000)
  expect(containers).toContain(
    `terminationGracePeriodSeconds (${grace}) > preStop sleep (${sleep}) + server.shutdown.timeout (${SHUTDOWN_TIMEOUT / 1000})`,
  )
  expect(containers).toContain(`\`server.shutdown.timeout\` ms (${SHUTDOWN_TIMEOUT})`)
  expect(at(service, 'spec', 'ports', 0, 'targetPort')).toBe('http')
  expect(at(hpa, 'spec', 'scaleTargetRef', 'name')).toBe(at(deployment, 'metadata', 'name'))
})

test('the air-gapped page names the package dependencies and optional features there are', () => {
  const deps = at(manifest(), 'dependencies')
  expect(typeof deps === 'object' && deps !== null ? Object.keys(deps) : []).toEqual(['oxc-parser'])
  expect(airGapped).toContain('`fyrqo` itself depends on one package, `oxc-parser`.')
  const features = Object.keys(FEATURE_PACKAGES).filter(isFeature)
  expect(airGapped).toContain(`features ${features.map((f) => `\`${f}\``).join(', ')}.`)
})

test('the support page names the runtime versions CI tests and the crates declare', () => {
  const ci = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
  const node = new Set([...ci.matchAll(/node-version: (\d+)/g)].map((m) => m[1]))
  const deno = new Set([...ci.matchAll(/deno-version: v(\d+)\.x/g)].map((m) => m[1]))
  expect([...node]).toHaveLength(1)
  expect([...deno]).toHaveLength(1)
  const row = (name: string): string =>
    support.split('\n').find((l) => l.startsWith(`| ${name} |`)) ?? ''
  expect(row('Node')).toStartWith(`| Node | ${[...node][0]} |`)
  expect(row('Deno')).toStartWith(`| Deno | ${[...deno][0]} |`)
  const bun = String(at(manifest(), 'engines', 'bun')).replace(/^>=/, '')
  expect(row('Bun')).toStartWith(`| Bun | ${bun} and later`)
  // The oldest one has a job of its own, and is the one a project is told to upgrade to.
  expect(ci).toContain('bun run preflight --oldest --no-main')
  expect(oldestVersion(ROOT)).toBe(bun)
  expect(row('Bun')).toContain(`; ${bun}: the unit tests |`)
  expect(oldBun(bun)).toBeUndefined()
  expect(oldBun(bun.replace(/\d+$/, (n) => String(Number(n) - 1)))?.message).toContain(
    `Bun ${bun} or newer`,
  )
  const cargo = (file: string): string =>
    /^rust-version = "([\d.]+)"/m.exec(readFileSync(join(ROOT, file), 'utf8'))?.[1] ?? ''
  expect(row('Rust')).toContain(`declare ${cargo('Cargo.toml')} as their minimum`)
  expect(row('Rust')).toContain(`(\`fyrqo-worker\`: ${cargo('crates/fyrqo-worker/Cargo.toml')})`)
})

test('SECURITY.md and the support page state the same response targets', () => {
  const targets = (text: string): string[] =>
    text.split('\n').filter((l) => /^\| (?:Acknowledgement|Fix or mitigation|Disclosure)/.test(l))
  expect(targets(security)).toHaveLength(3)
  expect(targets(support)).toEqual(targets(security))
  expect(targets(security)).toEqual([
    '| Acknowledgement of a report | 2 business days |',
    '| Fix or mitigation of a critical issue | 7 days |',
    '| Disclosure | a GitHub security advisory, with a CVE id on request |',
  ])
})
