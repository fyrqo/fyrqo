/** The options of the languages besides TypeScript: `rust` and `duoryn`. */
import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { bool, str, whole } from './schema-fields.ts'

export const rustSpec: Spec = {
  type: 'object',
  doc: 'Building the Rust runtime (`--runtime rust`).',
  keys: {
    targetDir: str(
      'Cargo target dir, shared by projects so crates compile once.',
      d.RUST_TARGET_DIR,
    ),
    cacheBytes: whole(
      'How large `targetDir` may get, in bytes. After a build that finds it larger, what no build has used for the longest time is removed. A `targetDir` of your own is left alone unless you set this. `0` removes nothing.',
      d.RUST_CACHE_BYTES,
      0,
    ),
    jobs: {
      type: 'number',
      doc: 'Parallel compile jobs. Default: half the CPU cores (keeps memory use low).',
    },
    release: bool('Optimized build (`cargo build --release`).', d.RUST_RELEASE),
    binary: str('Name of the server binary written to `dist/server`.', d.RUST_BINARY),
    genDir: str(
      'Where the generated crate is written, relative to the root. Default: `rust` in `workDir`.',
    ),
    fyrqo: {
      type: 'string',
      doc: 'Path to a local checkout of the `fyrqo` crates (instead of crates.io). Found automatically inside the Fyrqo repo.',
    },
  },
}

export const duorynSpec: Spec = {
  type: 'object',
  doc: 'Functions in `.duo` files, called with `import { total } from "duo:lib/prices"` (experimental).',
  keys: {
    compiler: {
      type: 'string',
      doc: `The Duoryn compiler, its portable edition: a path from the root. Without it: \`${d.ENV_DUORYN}\`, then \`duoryn\` on the PATH. Fyrqo never downloads it.`,
    },
    workers: {
      type: 'number',
      integer: true,
      min: 1,
      doc: `Processes of a server in Duoryn (\`runtime: "duoryn"\`) that compute at once. A request that waits, such as for the JavaScript beside it, holds none of them, and others stand in for those that compute for long. Default: one for each processor of the machine that it runs on, at least ${d.DUORYN_WORKERS_LEAST}.`,
    },
    waiting: {
      type: 'number',
      integer: true,
      min: 1,
      doc: `Requests that may wait at once in a server in Duoryn for the JavaScript or the Rust server behind it. Further ones get a 503 at once. One that waits for the Rust server, or sends more than ${d.DUORYN_LANE_BYTES / 1024} KB, takes a process and about ${d.DUORYN_WAITING_BYTES / 1000} KB of memory, the others a small part of that. Default: as many as fit into a quarter of the memory that the server may use, and into half of the processes that the system allows, at least ${d.DUORYN_WAITING_LEAST}.`,
    },
    processes: {
      type: 'number',
      integer: true,
      min: 1,
      doc: 'The most processes that run the functions beside a server, where Duoryn is a program of its own. The workers of the server share them. Each has one call at a time: one starts with the first call, more when all are busy. Default: the processors, less the tenth that the server leaves free.',
    },
    timeLimit: {
      type: 'union',
      of: [
        { type: 'number', integer: true, min: 1 },
        { type: 'enum', values: [false] },
      ],
      doc: 'Milliseconds one call may take there. Then its process is ended, and the call fails. `false`: no limit but the day after which a program ends a call by itself. WebAssembly runs in the thread of its caller, where nothing can stop a call.',
      default: d.DUORYN_TIME_LIMIT,
    },
  },
}
