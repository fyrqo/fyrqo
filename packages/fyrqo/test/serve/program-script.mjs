/**
 * A program of the tests that a server starts and calls (`serve/program.ts`, `crates/fyrqo-server/src/beside/turns.rs`):
 * each unit gives the bytes of the answer, from the JSON of its arguments. The tests put the path of Bun before it.
 */
import { spawn } from 'node:child_process'
import { writeSync } from 'node:fs'
import { connect } from 'node:net'

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const say = (text) => writeSync(2, text)
const units = {
  pid: () => `=${process.pid}`,
  echo: (args) => `=[${args.join(',')}]`,
  raw: (args) => JSON.parse(args[0]),
  slow(args) {
    wait(Number(args[0]))
    return `=${process.pid}`
  },
  forever() {
    for (;;);
  },
  stop() {
    say('app.duo:3: list index 7 outside range\n')
    say('  called from app.duo:9\n  called from fyrqo-main.duo:4\n')
    process.exit(1)
  },
  /** Leaves a process behind that has its standard error. */
  leave() {
    spawn('sleep', ['8'], { stdio: ['ignore', 'ignore', 2], detached: true }).unref()
    units.stop()
  },
  flood(args) {
    for (let i = 0; i < Number(args[0]); i++) say(`line ${i}\n`)
    units.stop()
  },
  shout() {
    for (;;) say(`${'on and on '.repeat(100)}\n`)
  },
  quit: () => process.exit(3),
  warn() {
    say('careful\n')
    return '=null'
  },
}

const frame = (call, text) => {
  const body = Buffer.from(text)
  const head = Buffer.alloc(8)
  head.writeUInt32LE(body.length, 0)
  head.writeUInt32LE(call, 4)
  return Buffer.concat([head, body])
}
let read = Buffer.alloc(0)
const socket = connect(process.env.FYRQO_BESIDE_SOCKET, () => socket.write(frame(0, '')))
socket.on('data', (chunk) => {
  read = Buffer.concat([read, chunk])
  while (read.length >= 8 && read.length >= 8 + read.readUInt32LE(0)) {
    const end = 8 + read.readUInt32LE(0)
    const call = read.readUInt32LE(4)
    const [unit, ...args] = read.toString('utf8', 8, end).split('\n')
    read = read.subarray(end)
    const text = units[unit](args)
    if (unit === 'warn') say('\u0001\n')
    socket.write(frame(call, text))
  }
})
socket.on('close', () => process.exit(0))
