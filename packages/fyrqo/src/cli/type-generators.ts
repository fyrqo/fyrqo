import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ResolvedConfig } from './config.ts'

type Project = Pick<ResolvedConfig, 'root' | 'types'>

/** Share one ordered generation pass across services. Never remember a failed pass. */
export function typeGenerators() {
  let last: string | undefined
  let pending: Promise<boolean> | undefined
  return async function run({ root, types }: Project): Promise<boolean> {
    const commands = types?.generate
    if (!types || !commands) {
      last = undefined
      return false
    }
    // Queue saves during a run, then check the latest file versions. Editors often
    // replace a file with a new inode and preserve the modification time.
    let waited = false
    while (pending) {
      await pending
      waited = true
    }
    const inputs = types.inputs?.map((input) => {
      const file = resolve(root, input)
      const stat = statSync(file, { bigint: true, throwIfNoEntry: false })
      if (!stat) return null
      if (!stat.isFile()) throw new Error(`[fyrqo] types.inputs expects a file: ${input}`)
      return [stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join('/')
    })
    const key = JSON.stringify([root, types, inputs])
    if (key === last) return waited
    last = undefined
    const execute = async () => {
      for (const [index, args] of commands.entries()) {
        const label = `[fyrqo] types.generate[${index}]`
        let child: { exited: Promise<number> }
        try {
          child = Bun.spawn([...args], {
            cwd: root,
            // Without it a child gets what Bun read before the command chose its `.env` files.
            env: process.env,
            stdin: 'ignore',
            stdout: 'inherit',
            stderr: 'inherit',
          })
        } catch {
          throw new Error(`${label} could not start. Check the executable and working directory.`)
        }
        const status = await child.exited
        if (status !== 0) throw new Error(`${label} exited with status ${status}`)
      }
      last = key
      return true
    }
    pending = execute()
    try {
      return await pending
    } finally {
      pending = undefined
    }
  }
}
