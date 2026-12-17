import { setup } from './index.ts'

const [root, ...args] = process.argv.slice(2)
if (!root) throw new Error('Expected a project root')
try {
  await setup(args, root)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
