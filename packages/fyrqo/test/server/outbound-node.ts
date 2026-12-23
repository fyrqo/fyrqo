// Runs in real Node, bundled by `outbound-options.test.ts`: the comparison's rows as JSON.
import { compare } from './outbound-options.ts'

process.stdout.write(JSON.stringify(await compare({ socket: '' })))
