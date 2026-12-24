import { execFile } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { isRecord } from '#config/guards'
import type { Action, Change, Control, Plan } from './engine.ts'
import { checkRoute, connectionsEnd, proxyRequest, waitForDrain } from './proxy.ts'
import { type SwitchUnit, stopLimit } from './runtime.ts'

const execute = promisify(execFile)

/** Operator-owned bridge. Arguments are fixed, the only input is non-secret release metadata. */
export async function requestHost(
  dir: string,
  phase: Action,
  request: Change | Plan,
  timeout = phase === 'drain' ? request.drainTimeout : request.timeout,
): Promise<Record<string, unknown>> {
  const path = join(dir, 'control')
  const props = lstatSync(path)
  if (!props.isFile() || (props.mode & 0o022) !== 0)
    throw new Error('Unsafe deployment control executable')
  let stdout: string
  try {
    const result = await execute(path, [phase, JSON.stringify(request)], {
      cwd: dir,
      timeout,
      maxBuffer: 65536,
      killSignal: 'SIGKILL',
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      },
    })
    stdout = result.stdout
  } catch {
    throw new Error(`Deployment target failed during ${phase}`)
  }
  let value: unknown
  try {
    value = JSON.parse(stdout)
  } catch {
    throw new Error(`Invalid target reply during ${phase}`)
  }
  if (
    !isRecord(value) ||
    value.ok !== true ||
    value.version !== 1 ||
    value.service !== request.service ||
    ('id' in request && value.id !== request.id)
  )
    throw new Error(`Unconfirmed ${phase} for ${request.service}`)
  return value
}

export function deploymentDir(root: string, home: string | undefined, plan: Plan) {
  const outside = 'Set FYRQO_DEPLOY_HOME to an absolute operator directory outside the project'
  if (!home || !isAbsolute(home)) throw new Error(outside)
  const project = realpathSync(root)
  // An ancestor of either path can be a symlink. Use the verified physical paths for all later operations.
  let path = home
  for (const part of ['', plan.target, plan.service]) {
    if (part) path = join(path, part)
    const st = lstatSync(path)
    if (!st.isDirectory() || (st.mode & 0o022) !== 0)
      throw new Error('Deployment directories must be private and cannot be symlinks')
    path = realpathSync(path)
    if (!relative(project, path).startsWith(`..${sep}`)) throw new Error(outside)
  }
  return path
}

/**
 * Proxy operations replace just the traffic phases. The app and operator own state and fencing. `switchUnit`: the units
 * Fyrqo runs itself, if it does.
 */
export function hostDriver(dir: string, plan: Plan, switchUnit?: SwitchUnit): Control {
  return async (phase, change) => {
    if (plan.proxy) {
      if (phase === 'route' || phase === 'promote' || phase === 'activate' || phase === 'abort') {
        const route = await proxyRequest(dir, plan, phase === 'promote' ? change : undefined)
        if (phase === 'route') return route
        const promoted = checkRoute(route, change)
        if (promoted !== (phase !== 'abort')) throw new Error('Unexpected proxy owner')
        if (phase === 'promote') return route
      }
      if (phase === 'drain') {
        // A server that is told to stop finishes its requests and sends the clients of channels away, who come back
        // over the new release. After its own `stopTimeout` it ends what is left: it is told when no more than that
        // remains here, so that a long download has all of `drainTimeout`.
        const deadline = performance.now() + change.drainTimeout
        await connectionsEnd(dir, change, change.drainTimeout - change.stopTimeout)
        const drainTimeout = Math.max(0, deadline - performance.now())
        const stopped = switchUnit?.(change.from, false, stopLimit(change))
        const [closed] = await Promise.all([
          waitForDrain(dir, { ...change, drainTimeout }),
          stopped,
        ])
        // The waiting is over: the operator's answer has the time of any phase.
        const reply = await requestHost(dir, phase, change, change.timeout)
        return { ...reply, closed }
      }
    }
    return requestHost(dir, phase, change)
  }
}
