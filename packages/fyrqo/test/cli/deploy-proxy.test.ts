import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { connect } from '#realtime'
import { serveBun } from '#serve/bun'
import { createHandler } from '#server'
import { loadConfig } from '../../src/cli/config.ts'
import {
  type Control,
  type Journal,
  nextChange,
  planFor,
  switchRelease,
} from '../../src/cli/deploy/engine.ts'
import { hostDriver } from '../../src/cli/deploy/host.ts'
import { withPeers } from '../../src/cli/deploy/peers.ts'
import { proxyRequest, serveProxy, waitForDrain } from '../../src/cli/deploy/proxy.ts'
import { managedRuntime } from '../../src/cli/deploy/runtime.ts'
import { defineDeploymentPeer, defineDeploymentState } from '../../src/server/deployment.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

function backend(slot: string) {
  const gate = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, srv) {
      if (srv.upgrade(req)) return
      if (new URL(req.url).pathname === '/events')
        return new Response(
          new ReadableStream({
            async start(stream) {
              stream.enqueue(new TextEncoder().encode(slot))
              await gate.promise
              stream.enqueue(new TextEncoder().encode(' done'))
              stream.close()
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        )
      // More than the network holds for a client that reads none of it.
      if (new URL(req.url).pathname === '/large') return new Response(new Uint8Array(30_000_000))
      return new Response(slot)
    },
    websocket: {
      message(ws, message) {
        ws.send(slot + ':' + String(message))
      },
    },
  })
  return { server, release: () => gate.resolve() }
}

/** A proxy in front of two servers, given by their ports. */
async function proxied(blue: number | undefined, green: number | undefined) {
  const spare = backend('spare')
  const listen = spare.server.port
  await spare.server.stop(true)
  const dir = create({
    'fyrqo.config.ts': `export default {resources:{workers:1},deploy:{target:'test',peers:true,state:'transfer',readiness:{successes:1},proxy:{listen:${listen},blue:${blue},green:${green}}},services:{site:{deploy:{proxy:{maxConnections:20}}}}}`,
  })
  const plan = planFor(await loadConfig(dir, 'production', {}, 'site'))
  const url = 'http://127.0.0.1:' + listen
  const initial = { slot: 'blue', generation: 3, revision: 'a'.repeat(40) } as const
  const change = nextChange(plan, 'blue', initial.revision, initial.generation, 'b'.repeat(40))
  const proxy = await serveProxy(dir, plan, initial)
  return { plan, initial, url, dir, change, proxy }
}

async function setup() {
  const blue = backend('blue'),
    green = backend('green')
  const { plan, initial, url, dir, change, proxy } = await proxied(
    blue.server.port,
    green.server.port,
  )
  const request = async () =>
    (await fetch(url, { keepalive: false, signal: AbortSignal.timeout(3000) })).text()
  const stop = async () => {
    blue.release()
    await blue.server.stop(true)
    await green.server.stop(true)
    await proxy.stop()
  }
  return { plan, initial, url, dir, change, proxy, blue, stop, request }
}

test('new connections switch, existing streams drain before retirement and rollback uses a new generation', async () => {
  const { plan, initial, url, dir, change, blue, stop, request } = await setup()
  try {
    expect(await request()).toBe('blue')
    const stream = await fetch(url + '/events', {
      keepalive: false,
      signal: AbortSignal.timeout(5000),
    })
    const reader = stream.body?.getReader()
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe('blue')
    expect(await proxyRequest(dir, plan, change)).toMatchObject({ slot: 'green', generation: 4 })
    await expect(proxyRequest(dir, plan, change)).rejects.toThrow('refused')
    expect(await request()).toBe('green')
    blue.release()
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe(' done')
    await reader?.read()
    await waitForDrain(dir, { ...change, drainTimeout: 2000 })
    const back = nextChange(plan, 'green', change.revision, change.generation, initial.revision)
    expect((await proxyRequest(dir, plan, back)).generation).toBe(5)
    expect(await request()).toBe('blue')
  } finally {
    await stop()
  }
}, 10000)

test('WebSockets stay on their chosen backend, a restart checks the durable route', async () => {
  const { url, plan, dir, change, initial, stop, request } = await setup()
  const ws = new WebSocket(url.replace('http:', 'ws:') + '/chat')
  try {
    const echo = (s: string) =>
      new Promise((resolve, reject) => {
        ws.onmessage = (e) => resolve(e.data)
        ws.onerror = reject
        ws.send(s)
      })
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve()
      ws.onerror = reject
    })
    expect(await echo('first')).toBe('blue:first')
    await proxyRequest(dir, plan, change)
    expect(await echo('last')).toBe('blue:last')
    expect(await request()).toBe('green')
    ws.close()
    await waitForDrain(dir, { ...change, drainTimeout: 1500 })
  } finally {
    ws.close()
    await stop()
  }
  expect(existsSync(join(dir, 'proxy.sock'))).toBe(false)
  await expect(serveProxy(dir, plan, initial)).rejects.toThrow('disagrees')
  const proxy = await serveProxy(dir, plan, {
    slot: 'green',
    revision: change.revision,
    generation: change.generation,
  })
  try {
    expect((await proxyRequest(dir, plan)).slot).toBe('green')
  } finally {
    await proxy.stop()
  }
}, 10000)

/** A control program of the operator, which confirms every phase. */
function operator(dir: string) {
  const path = join(dir, 'control')
  writeFileSync(
    path,
    `#!${process.execPath}
const { service, id } = JSON.parse(process.argv[3])
console.log(JSON.stringify({ ok: true, version: 1, service, id, idle: true }))
`,
  )
  chmodSync(path, 0o700)
}

test('a deployment ends although clients hold the release before it, and so does the next', async () => {
  const { plan, initial, url, dir, change, stop, request } = await setup()
  operator(dir)
  const silent = createConnection({ port: Number(new URL(url).port), host: '127.0.0.1' })
  silent.on('error', () => {}).pause()
  try {
    silent.write('GET /large HTTP/1.1\r\nhost: site\r\n\r\n')
    const events = await fetch(url + '/events', { keepalive: false })
    expect((await proxyRequest(dir, plan)).counts.blue).toBe(2)
    await expect(proxyRequest(dir, plan, change, true)).rejects.toThrow('refused')
    await proxyRequest(dir, plan, change)
    const drained = hostDriver(dir, plan)('drain', { ...change, drainTimeout: 300 })
    expect(await request()).toBe('green')
    expect(await drained).toMatchObject({ idle: true, closed: 2 })
    await expect(events.text()).rejects.toThrow()
    const back = nextChange(plan, 'green', change.revision, change.generation, initial.revision)
    expect((await proxyRequest(dir, plan, back)).counts).toEqual({ blue: 0, green: 0 })
    expect(await request()).toBe('blue')
  } finally {
    silent.destroy()
    await stop()
  }
}, 10000)

test('the unit of the old release is stopped first, and sends the clients of channels to the new one', async () => {
  const release = (slot: string) =>
    serveBun(
      createHandler({
        routes: [],
        manifest: { islands: {}, loader: '' },
        channels: { chat: { which: () => slot } },
      }),
      { port: 0, host: '127.0.0.1', shutdown: { signals: false, timeout: 1500 } },
    )
  const servers = { blue: await release('blue'), green: await release('green') }
  const { plan, url, dir, change, proxy } = await proxied(servers.blue.port, servers.green.port)
  operator(dir)
  const client = connect<never>('chat', { baseUrl: url })
  try {
    expect(await client.call('which', null)).toBe('blue')
    await proxyRequest(dir, plan, change)
    const units: string[] = []
    const unit = async (slot: 'blue' | 'green', start: boolean) => {
      units.push(`${slot} ${start ? 'starts' : 'stops'}`)
      await servers[slot].stop()
    }
    const asked = performance.now()
    const done = await managedRuntime(unit, hostDriver(dir, plan, unit))('drain', change)
    expect(done).toMatchObject({ idle: true, closed: 0 })
    expect(performance.now() - asked).toBeLessThan(4000)
    expect(units).toEqual(['blue stops'])
    expect(await client.call('which', null)).toBe('green')
  } finally {
    client.close()
    await proxy.stop()
    await Promise.all([servers.blue.stop(), servers.green.stop()])
  }
}, 20000)

test('a download has all of drainTimeout, also where the server that is told to stop ends sooner', async () => {
  const file = () =>
    new Response(
      new ReadableStream({
        async start(out) {
          out.enqueue(new TextEncoder().encode('first '))
          await Bun.sleep(900)
          out.enqueue(new TextEncoder().encode('last'))
          out.close()
        },
      }),
    )
  const release = () =>
    serveBun(
      createHandler({
        routes: [{ id: '/file', pattern: '/file', layouts: [], endpoint: { GET: file } }],
        manifest: { islands: {}, loader: '' },
      }),
      { port: 0, host: '127.0.0.1', shutdown: { signals: false, timeout: 200 } },
    )
  const servers = { blue: await release(), green: await release() }
  const { plan, url, dir, change, proxy } = await proxied(servers.blue.port, servers.green.port)
  operator(dir)
  try {
    const download = await fetch(`${url}/file`, { keepalive: false })
    await proxyRequest(dir, plan, change)
    const unit = (slot: 'blue' | 'green') => servers[slot].stop()
    const times = { drainTimeout: 3000, stopTimeout: 200 }
    const done = hostDriver(dir, plan, unit)('drain', { ...change, ...times })
    expect(await download.text()).toBe('first last')
    expect(await done).toMatchObject({ idle: true, closed: 0 })
  } finally {
    await proxy.stop()
    await Promise.all([servers.blue.stop(), servers.green.stop()])
  }
}, 20000)

function applicationPeers(dir: string, events: string[]) {
  const path = join(dir, 'blue.sock')
  let value = 'snapshot'
  let sequence = 1
  let staged = ''
  let pending = 1
  const restore = defineDeploymentState({
    version: 'demo',
    maxBytes: 1024,
    async begin() {
      let data = ''
      return {
        async write(chunk) {
          data += new TextDecoder().decode(chunk)
        },
        async seal() {
          staged += data
        },
        async abort() {},
      }
    },
  })
  const source = defineDeploymentPeer({
    service: 'site',
    slot: 'blue',
    authorize: () => true,
    async handle(e) {
      events.push('blue ' + e.phase)
      if (e.phase === 'freeze') {
        value = ' delta'
        sequence++
        return { sequence }
      }
      if (e.phase === 'drain')
        return { pending: { requests: 0, jobs: 0, transfers: pending-- > 0 ? 1 : 0 } }
      return {}
    },
  })
  const blue = Bun.serve({
    unix: path,
    fetch(req) {
      if (new URL(req.url).pathname === '/app-data')
        return new Response(value, { headers: { 'x-sequence': String(sequence) } })
      return source(req)
    },
  })
  const green = Bun.serve({
    unix: join(dir, 'green.sock'),
    fetch: defineDeploymentPeer({
      service: 'site',
      slot: 'green',
      authorize: () => true,
      async handle(e) {
        events.push('green ' + e.phase)
        if (e.phase === 'sync' || e.phase === 'seal') {
          const response = await fetch('http://localhost/app-data', {
            unix: path,
            keepalive: false,
          })
          if (!response.body) throw new Error('missing state')
          const base = e.phase === 'sync' ? null : 1
          const { sequence } = await restore.restore(
            {
              version: 'demo',
              generation: e.generation,
              base,
              sequence: Number(response.headers.get('x-sequence')),
              bytes: Number(response.headers.get('content-length')),
            },
            response.body,
            { generation: e.generation, sequence: base },
          )
          return { sequence, durable: true, validated: true }
        }
        return { ready: staged === 'snapshot delta' }
      },
    }),
  })
  return {
    stopSource: () => blue.stop(true),
    data: () => staged,
    stop: () => Promise.all([blue.stop(true), green.stop(true)]),
  }
}

test('apps transfer their own data directly, confirm the live switch and report pending transfers before stop', async () => {
  const { change, plan, dir, stop, request } = await setup()
  const events: string[] = []
  const peers = applicationPeers(dir, events)
  const journal: Journal = { change, status: 'pending', steps: [] }
  const traffic = hostDriver(dir, plan)
  const control: Control = async (phase, c) => {
    switch (phase) {
      case 'route':
      case 'promote':
        return traffic(phase, c)
      case 'check':
        return {
          revision: c.revision,
          digest: 'sha256:' + 'a'.repeat(64),
          provenance: true,
          standby: true,
          capacity: true,
          compatible: true,
        }
      case 'probe':
        return { revision: c.revision, ready: true, workers: true, backend: true }
      case 'freeze':
        return { generation: c.generation, fenced: true }
      case 'activate':
        return { generation: c.generation, owner: c.to }
      case 'verify':
        return { revision: c.revision, healthy: (await request()) === 'green' }
      case 'drain':
        events.push('operator drain')
        await waitForDrain(dir, c)
        return { idle: true }
      default:
        return {}
    }
  }
  try {
    expect(await request()).toBe('blue')
    const samples: string[] = []
    await Promise.all([
      switchRelease(
        journal,
        withPeers(dir, control, journal, () => {}),
        () => {},
      ),
      (async () => {
        for (let i = 0; i < 24; i++) samples.push(await request())
      })(),
    ])
    expect(samples).toHaveLength(24)
    expect(samples.every((slot) => slot === 'blue' || slot === 'green')).toBe(true)
    expect(journal.status).toBe('live')
    expect(events).toEqual([
      'blue prepare',
      'green prepare',
      'blue sync',
      'green sync',
      'blue freeze',
      'green seal',
      'green armed',
      'green activate',
      'blue retire',
      'blue drain',
      'blue drain',
      'operator drain',
    ])
    expect(journal.pending).toEqual({ requests: 0, jobs: 0, transfers: 0 })
    expect(peers.data()).toBe('snapshot delta')
    expect(JSON.stringify(journal)).not.toContain('snapshot')
  } finally {
    await peers.stop()
    await stop()
  }
})

test('recovery after a lost drain reply can finish after the source has shut down', async () => {
  const { change, plan, dir, stop } = await setup()
  const events: string[] = []
  const peers = applicationPeers(dir, events)
  const journal: Journal = { change, status: 'pending', steps: [] }
  const traffic = hostDriver(dir, plan)
  let drains = 0
  const control: Control = async (phase, c) => {
    if (phase === 'route' || phase === 'promote') return traffic(phase, c)
    if (phase === 'drain') {
      if (++drains === 1) {
        await peers.stopSource()
        throw new Error('operator reply lost')
      }
      return { idle: true }
    }
    return {
      revision: c.revision,
      digest: 'sha256:' + 'b'.repeat(64),
      standby: true,
      compatible: true,
      provenance: true,
      capacity: true,
      ready: true,
      backend: true,
      workers: true,
      generation: c.generation,
      fenced: true,
      owner: c.to,
      healthy: true,
    }
  }
  try {
    const saved: Journal[] = []
    const save = (j: Journal) => {
      saved.push(structuredClone(j))
    }
    const run = withPeers(dir, control, journal, save)
    await expect(switchRelease(journal, run, save)).rejects.toThrow('operator reply lost')
    expect(journal.status).toBe('incomplete')
    const checkpoint = saved.find((j) => j.pending?.transfers === 0 && j.status === 'pending')
    if (!checkpoint) throw new Error('Missing durable peer drain acknowledgement')
    await switchRelease(checkpoint, withPeers(dir, control, checkpoint, save), save, true)
    expect(checkpoint.status).toBe('live')
    expect(drains).toBe(2)
    expect(events.filter((event) => event === 'blue retire')).toHaveLength(1)
  } finally {
    await peers.stop()
    await stop()
  }
})

test('with no time to wait, the old app is asked once, and the proxy closes what is left', async () => {
  const { change, plan, url, dir, stop } = await setup()
  const peers = applicationPeers(dir, [])
  const journal: Journal = { change, status: 'pending', steps: [] }
  operator(dir)
  try {
    const events = await fetch(url + '/events', { keepalive: false })
    await proxyRequest(dir, plan, change)
    const control = withPeers(dir, hostDriver(dir, plan), journal, () => {})
    const now = { ...change, drainTimeout: 0, stopTimeout: 0 }
    await expect(control('drain', now)).rejects.toThrow('still has pending work')
    expect(await control('drain', now)).toMatchObject({ idle: true, closed: 1 })
    await expect(events.text()).rejects.toThrow()
  } finally {
    await peers.stop()
    await stop()
  }
})

test('proxy refuses a different service or backend configuration before changing live traffic', async () => {
  const { plan, dir, change, stop, request } = await setup()
  try {
    if (!plan.proxy) throw new Error('missing proxy options')
    const other = { ...plan, proxy: { ...plan.proxy, blue: plan.proxy.green } }
    await expect(proxyRequest(dir, other)).rejects.toThrow('configuration')
    await expect(proxyRequest(dir, other, change)).rejects.toThrow('refused')
    await expect(proxyRequest(dir, { ...plan, service: 'other' }, change)).rejects.toThrow(
      'refused',
    )
    expect(await request()).toBe('blue')
  } finally {
    await stop()
  }
})

test('stale control sockets recover, live sockets and ordinary files stay intact', async () => {
  const { dir, plan, initial, proxy, request, stop } = await setup()
  const path = join(dir, 'proxy.sock')
  try {
    await expect(serveProxy(dir, plan, initial)).rejects.toThrow('already exists')
    expect(await request()).toBe('blue')
    await proxy.stop()
    writeFileSync(path, 'keep')
    await expect(serveProxy(dir, plan, initial)).rejects.toThrow('already exists')
    expect(readFileSync(path, 'utf8')).toBe('keep')
    unlinkSync(path)
    // _exit deliberately skips the listener's normal socket cleanup.
    const child = Bun.spawnSync([
      process.execPath,
      '-e',
      `Bun.serve({unix:process.argv[1],fetch(){return new Response()}});process.kill(process.pid,'SIGKILL')`,
      path,
    ])
    expect(child.signalCode).toBe('SIGKILL')
    expect(existsSync(path)).toBe(true)
    const restarted = await serveProxy(dir, plan, initial)
    try {
      expect(await request()).toBe('blue')
    } finally {
      await restarted.stop()
    }
  } finally {
    await stop()
  }
})

test('proxy shutdown has a deadline for clients that never finish', async () => {
  const { dir, plan, initial, proxy, url, stop } = await setup()
  await proxy.stop()
  const bounded = await serveProxy(dir, { ...plan, drainTimeout: 50 }, initial)
  const client = createConnection({
    port: Number(new URL(url).port),
    host: '127.0.0.1',
    allowHalfOpen: true,
  })
  try {
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve)
      client.once('error', reject)
    })
    expect((await proxyRequest(dir, plan)).counts.blue).toBe(1)
    await Promise.all([bounded.stop(), bounded.stop()])
    expect(existsSync(join(dir, 'proxy.sock'))).toBe(false)
  } finally {
    client.destroy()
    await bounded.stop()
    await stop()
  }
})
