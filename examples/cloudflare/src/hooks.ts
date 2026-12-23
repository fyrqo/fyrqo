import type { RunningApp } from 'fyrqo/server'

/** Runs with the first request a Worker's isolate answers: `env` holds the vars and secrets, and the stores are there. */
export async function onStart({ env, kv }: RunningApp) {
  await kv.set('started', env.GREETING)
}
