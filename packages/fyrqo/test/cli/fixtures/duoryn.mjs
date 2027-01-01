/**
 * A small stand-in for Duoryn's compiler, which CI does not have: the same commands, output files and form of errors.
 * Each `fn name(a: Int, b: Int) -> Int` of a file adds its two numbers in a real WebAssembly module, and the number in
 * `// plus 3` of the file or of one that it uses. `BAD` in a file is a mistake there. A sum below zero stops the call.
 * A build without `--library` writes a program: a script that connects to the server's socket and answers the calls of
 * the files that the `duoryn.toml` beside the generated main names, as `cli/duo-program.ts` has them.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('duoryn 99.0.0 (stand-in)')
  process.exit(0)
}
const [, entry] = args
const out = args[args.indexOf('-o') + 1]

const fail = (message) => {
  console.error(message)
  process.exit(1)
}
const read = (file) => {
  const text = readFileSync(file, 'utf8')
  text.split('\n').forEach((line, i) => {
    const at = line.indexOf('BAD')
    if (at >= 0) fail(`${file}:${i + 1}:${at + 1}  E206  type mismatch: expected Int, found Text`)
  })
  const used = [...text.matchAll(/^use ([\w./-]+)/gm)]
    .map(([, name]) => join(dirname(file), `${name}.duo`))
    .filter(existsSync)
  return used.reduce((sum, at) => sum + read(at), Number(/\/\/ plus (\d+)/.exec(text)?.[1] ?? 0))
}

const functionsOf = (file) => [
  ...readFileSync(file, 'utf8').matchAll(
    /^fn (\w+)\((\w+): Int, (\w+): Int\) -> Int(?: uses ([\w, ]+))?/gm,
  ),
]

if (args[0] === 'doc') {
  const functions = functionsOf(entry).map(([, name, a, b, uses]) => ({
    name,
    parameters: [{ name: a }, { name: b }],
    result: 'Int',
    effects: uses ? uses.trim().split(', ') : [],
  }))
  console.log(JSON.stringify({ ok: true, functions }))
  process.exit(0)
}

if (args[0] === 'build' && !args.includes('--library')) {
  const folder = dirname(resolve(entry))
  const main = readFileSync(entry, 'utf8')
  const units = {}
  const toml = readFileSync(join(folder, 'duoryn.toml'), 'utf8')
  for (const [, alias, path] of toml.matchAll(/^(m\d+) = \{ path = "([^"]+)"/gm)) {
    const file = join(folder, path)
    for (const [, unit] of main.matchAll(new RegExp(`"([^"]+)" \\{ return \\w+\\(${alias}\\.`, 'g')))
      units[unit] = { plus: read(file), file: basename(file) }
  }
  writeFileSync(
    out,
    `#!${process.execPath}
// for ${args.includes('--target') ? args[args.indexOf('--target') + 1] : 'x86-64'}
const units = ${JSON.stringify(units)}
const frame = (call, text) => {
  const body = Buffer.from(text)
  const head = Buffer.alloc(8)
  head.writeUInt32LE(body.length, 0)
  head.writeUInt32LE(call, 4)
  return Buffer.concat([head, body])
}
let read = Buffer.alloc(0)
const { connect } = require('node:net')
const path = process.env.FYRQO_BESIDE_SOCKET
const answers = connect(path, () => {
  answers.write(frame(0, ''))
  connect(path).on('data', calls).on('close', () => process.exit(0))
})
function calls(chunk) {
  read = Buffer.concat([read, chunk])
  while (read.length >= 8 && read.length >= 8 + read.readUInt32LE(0)) {
    const end = 8 + read.readUInt32LE(0)
    const call = read.readUInt32LE(4)
    const [unit, a, b] = read.toString('utf8', 8, end).split('\\n')
    read = read.subarray(end)
    // Calls that are taken back: none is left here, as each takes no time.
    if (!unit) {
      answers.write(frame(call, ''))
      continue
    }
    const sum = Number(a) + Number(b) + units[unit].plus
    if (sum < 0) {
      console.error(units[unit].file + ':1: a sum below zero\\n  called from fyrqo-main.duo:7')
      process.exit(1)
    }
    answers.write(frame(call, '=' + sum))
  }
}
`,
  )
  chmodSync(out, 0o755)
  process.exit(0)
}

const plus = read(entry)
const functions = functionsOf(entry)
if (functions.length === 0) fail(`${entry}:1:1  E113  this library has no function that others can call`)
// The native edition knows no `--library`: it writes a program.
if (process.env.STAND_IN_NATIVE) {
  writeFileSync(out, 'a program')
  process.exit(0)
}

const base = out.replace(/\.js$/, '')
// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add i32.const plus i32.add))
writeFileSync(
  `${base}.wasm`,
  new Uint8Array([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 7, 1, 0x60, 2, 0x7f, 0x7f, 1, 0x7f, 3, 2, 1, 0],
    ...[7, 7, 1, 3, 0x61, 0x64, 0x64, 0, 0, 10, 12, 1, 10, 0, 0x20, 0, 0x20, 1, 0x6a, 0x41, plus],
    ...[0x6a, 0x0b],
  ]),
)
writeFileSync(
  `${base}.d.ts`,
  `export class DuorynError extends Error {
  readonly failed: boolean;
}

export default function load(module: WebAssembly.Module): {
${functions.map(([sign, name, a, b]) => `  /** \`${sign}\` */\n  ${name}(${a}: number, ${b}: number): number;`).join('\n')}
};
`,
)
writeFileSync(
  out,
  `class DuorynError extends Error {
  constructor(message, failed) { super(message); this.name = 'DuorynError'; this.failed = failed }
}
export { DuorynError }
export default function load(module) {
  const { add } = new WebAssembly.Instance(module, {}).exports
  globalThis.standInLoads = (globalThis.standInLoads ?? 0) + 1
  const call = (a, b) => {
    const sum = add(a, b)
    if (sum < 0) throw new DuorynError('${basename(entry)}:1: a sum below zero', true)
    return sum
  }
  return { ${functions.map(([, name]) => `"${name}": call`).join(', ')} }
}
`,
)
