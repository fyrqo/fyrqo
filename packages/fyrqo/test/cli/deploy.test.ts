import { afterAll, expect, test } from 'bun:test'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import {
  type Action,
  type Control,
  type Journal,
  nextChange,
  planFor,
  switchRelease,
} from '../../src/cli/deploy/engine.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

async function rollout() {
  const root = create({
    'fyrqo.config.ts': `export default {resources:{workers:1},deploy:{target:'test',state:'transfer',isolation:'sev-snp',readiness:{successes:1}},services:{api:{}}}`,
  })
  const plan = planFor(await loadConfig(root, 'production', {}, 'api'))
  const change = nextChange(plan, 'blue', 'a'.repeat(40), 1, 'b'.repeat(40))
  const journal: Journal = { change, status: 'pending', steps: [] }
  let slot = 'blue'
  const history: Action[] = []
  const driver: Control = async (action, c): Promise<Record<string, unknown>> => {
    history.push(action)
    switch (action) {
      case 'route':
        return {
          slot,
          generation: slot === c.from ? c.generation - 1 : c.generation,
          revision: slot === c.from ? c.previous : c.revision,
        }
      case 'check':
        return {
          revision: c.revision,
          digest: `sha256:${'d'.repeat(64)}`,
          capacity: true,
          standby: true,
          compatible: true,
          provenance: true,
        }
      case 'attest':
        return { verified: true, isolation: c.isolation, digest: c.digest, nonce: c.id }
      case 'probe':
        return { revision: c.revision, backend: true, ready: true, workers: true }
      case 'freeze':
        return { generation: c.generation, sequence: 15, fenced: true }
      case 'seal':
        return { sequence: 15, durable: true, validated: true }
      case 'promote':
        slot = c.to
        return {}
      case 'activate':
        return { owner: c.to, generation: c.generation }
      case 'verify':
        return { revision: c.revision, healthy: true }
      case 'drain':
        return { idle: true }
      default:
        return {}
    }
  }
  return { journal, history, driver, root, plan }
}

test('standby, fresh attestation and final state must precede ownership and traffic', async () => {
  const { journal, history, driver } = await rollout()
  await switchRelease(journal, driver, () => {})
  expect(journal.status).toBe('live')
  expect(history).toEqual([
    'route',
    'check',
    'stage',
    'attest',
    'warm',
    'probe',
    'sync',
    'freeze',
    'seal',
    'promote',
    'route',
    'activate',
    'verify',
    'drain',
  ])
})

test('reject stale evidence and incomplete state before promotion', async () => {
  for (const failure of ['attest', 'seal', 'freeze', 'check']) {
    const { journal, history, driver } = await rollout()
    await expect(
      switchRelease(
        journal,
        async (a, c) => (a === failure ? {} : driver(a, c)),
        () => {},
      ),
    ).rejects.toThrow()
    expect(history).not.toContain('promote')
    if (failure !== 'check') expect(history).toContain('abort')
    expect(journal.status).toBe('aborted')
  }
})

test('a stale operator route cannot authorize an activation or an abort', async () => {
  for (const field of ['revision', 'generation']) {
    const { journal, driver, history } = await rollout()
    const stale: Control = async (action, change) => {
      const reply = await driver(action, change)
      if (action === 'route' && reply.slot === change.to)
        return { ...reply, [field]: field === 'revision' ? change.previous : change.generation - 1 }
      return reply
    }
    await expect(switchRelease(journal, stale, () => {})).rejects.toThrow('generation or revision')
    expect(history).not.toContain('activate')
    expect(history).not.toContain('abort')
    expect(journal.status).toBe('incomplete')
    await switchRelease(journal, driver, () => {}, true)
    expect(journal.status).toBe('live')
  }
})

test('a lost switch reply never kills the new owner, recovery finishes the same generation', async () => {
  const { journal, history, driver } = await rollout()
  const lost: Control = async (a, c) => {
    const result = await driver(a, c)
    if (a === 'promote') throw new Error('reply lost')
    return result
  }
  await expect(switchRelease(journal, lost, () => {})).rejects.toThrow('reply lost')
  expect(journal.status).toBe('incomplete')
  expect(history).not.toContain('abort')
  await switchRelease(journal, driver, () => {}, true)
  expect(journal.status).toBe('live')
  expect(history.filter((a) => a === 'promote')).toHaveLength(1)
})

test('recovery never guesses ownership after an unexpected route change', async () => {
  const { journal, history, driver } = await rollout()
  const routeOnly =
    (slot: string): Control =>
    async (a, c) =>
      a === 'route'
        ? {
            slot,
            generation: slot === c.from ? c.generation - 1 : c.generation,
            revision: slot === c.from ? c.previous : c.revision,
          }
        : driver(a, c)
  await expect(switchRelease(journal, routeOnly('green'), () => {}, true)).rejects.toThrow(
    'Unexpected live',
  )
  expect(history).toEqual([])
  journal.steps.push(
    { phase: 'stage', time: '' },
    { phase: 'promote', time: '' },
    { phase: 'activate', time: '' },
  )
  await expect(switchRelease(journal, routeOnly('blue'), () => {}, true)).rejects.toThrow(
    'ownership',
  )
  expect(history).toEqual([])
  expect(journal.status).toBe('incomplete')
})
test('deployment CLI locks and records one service, inspects and rolls back a verified revision', async () => {
  const { root, journal } = await rollout()
  const home = create({})
  const dir = join(home, 'test', 'api')
  const { mkdirSync, chmodSync } = await import('node:fs')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'control')
  const old = journal.change.previous
  const next = journal.change.revision
  writeFileSync(
    path,
    `#!${process.execPath}
 import {existsSync,readFileSync,writeFileSync} from 'node:fs'
 const [, , action, packet] = process.argv
 const c=JSON.parse(packet)
 let active=existsSync("state")?JSON.parse(readFileSync("state","utf8")):{slot:"blue",generation:1,revision:"${old}"}
 if(action==="promote"){
   active={slot:c.to,revision:c.revision,previous:c.previous,generation:c.generation}
   writeFileSync('state',JSON.stringify(active))
 }
 console.log(JSON.stringify({ok:true,service:c.service,id:c.id,version:1,...active,
  revision:['inspect','route'].includes(action)?active.revision:c.revision,provenance:true,capacity:true,compatible:true,standby:true,
  digest:'sha256:'+'d'.repeat(64),nonce:c.id,isolation:c.isolation,verified:true,ready:true,workers:true,backend:true,
  generation:['inspect','route'].includes(action)?active.generation:c.generation,fenced:true,sequence:42,validated:true,durable:true,
  owner:c.to,healthy:true,idle:true}))
 `,
  )
  chmodSync(path, 0o700)
  const cli = (...args: string[]) =>
    Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, '../../bin/fyrqo.ts'),
        'deploy',
        ...args,
        '--root',
        root,
        '--json',
      ],
      { env: { ...process.env, FYRQO_DEPLOY_HOME: home } },
    )
  expect(
    cli('apply', '--service=api', '--release', next, '--misspelled').stderr.toString(),
  ).toContain('Unknown deployment option')
  expect(existsSync(join(dir, 'state'))).toBe(false)
  writeFileSync(
    join(dir, 'journal.json'),
    JSON.stringify({ ...journal, steps: [{ phase: 'check', time: '' }] }),
  )
  expect(cli('recover', 'api').stdout.toString()).toContain('aborted')
  expect(cli('logs', 'api').stdout.toString()).toContain('check')
  const apply = cli('apply', 'api', '--release', next)
  expect(apply.stderr.toString()).toBe('')
  expect(apply.exitCode).toBe(0)
  expect(cli('status', 'api').stdout.toString()).toContain(next)
  expect(cli('rollback', 'api').stdout.toString()).toContain(old)
  expect(cli('verify', 'api').stdout.toString()).toContain('"healthy":true')
  expect(cli('logs', 'api').stdout.toString()).toContain('drain')
  expect(cli('plan', '--all').stdout.toString()).toContain('sev-snp')
  expect(cli('apply', 'api', '--release', 'main').exitCode).not.toBe(0)
  writeFileSync(join(dir, 'deploy.lock'), 'other')
  expect(cli('apply', 'api', '--release', next).stderr.toString()).toContain('locked')
}, 15000)

test('the built-in proxy says at its start when limits take all visitors for one', () => {
  const says = (server: string, limits = `app:{rateLimit:{'/login':{limit:5,window:60}}},`) => {
    const root = create({
      'fyrqo.config.ts': `export default {${limits}server:${server},deploy:{target:'test',proxy:{listen:5601,blue:5602,green:5603}},services:{api:{}}}`,
    })
    const command = [process.execPath, join(import.meta.dir, '../../bin/fyrqo.ts')]
    return Bun.spawnSync([...command, 'deploy', 'proxy', 'api', '--root', root], {
      env: { ...process.env, FYRQO_DEPLOY_HOME: '' },
    }).stderr.toString()
  }
  expect(says('{}')).toContain('api: rateLimit takes all visitors for one')
  for (const quiet of [says('{trustProxy:1}'), says('{proxyProtocol:true}'), says('{}', '')]) {
    expect(quiet).toContain('FYRQO_DEPLOY_HOME')
    expect(quiet).not.toContain('takes all visitors')
  }
}, 20000)

test('launchers address two fixed operator slots without accepting application commands', async () => {
  const { runtimeCommands } = await import('../../src/cli/deploy/runtime.ts')
  const slots = { blue: 'app-a', green: 'app-b' }
  for (const provider of ['podman', 'docker']) {
    const command = runtimeCommands({ ...slots, provider })
    expect(command('green', true, 30_000)).toEqual({ file: provider, args: ['start', 'app-b'] })
    // Without `-t` a container has ten seconds, however long its server may take.
    expect(command('blue', false, 90_000).args).toEqual(['stop', '-t', '89', 'app-a'])
    expect(command('blue', false, 1500).args).toEqual(['stop', '-t', '1', 'app-a'])
  }
  expect(runtimeCommands({ ...slots, provider: 'systemd' })('blue', false, 9000).args).toEqual([
    '--user',
    'stop',
    'app-a.service',
  ])
  expect(
    runtimeCommands({ ...slots, provider: 'kubernetes', namespace: 'team', replicas: 2 })(
      'green',
      true,
      9000,
    ).args,
  ).toEqual(['--namespace', 'team', 'scale', 'deployment/app-b', '--replicas=2'])
  for (const profile of [
    { ...slots, provider: 'custom' },
    { ...slots, provider: 'docker', green: '--flag' },
    { ...slots, provider: 'podman', green: slots.blue },
  ]) {
    expect(() => runtimeCommands(profile)).toThrow()
  }
})

test('operator profiles must stay outside the app even when a parent directory is an alias', async () => {
  const { plan, root } = await rollout()
  const { deploymentDir } = await import('../../src/cli/deploy/host.ts')
  const { mkdirSync, symlinkSync } = await import('node:fs')
  const privateDir = join(root, 'profiles')
  mkdirSync(join(privateDir, plan.target, plan.service), { recursive: true, mode: 0o700 })
  const base = create({})
  symlinkSync(root, join(base, 'checkout'), 'dir')
  const alias = join(base, 'checkout', 'profiles')
  expect(() => deploymentDir(root, alias, plan)).toThrow('outside the project')
  expect(() => deploymentDir(join(base, 'checkout'), privateDir, plan)).toThrow(
    'outside the project',
  )
})
