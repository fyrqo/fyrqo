/**
 * A small stand-in for Duoryn's compiler, which CI does not have: the same commands, output files and form of errors.
 * Each `fn name(a: Int, b: Int) -> Int` of a file adds its two numbers in a real WebAssembly module, and the number in
 * `// plus 3` of the file or of one that it uses. `BAD` in a file is a mistake there. A sum below zero stops the call.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('duoryn 0.0.0 (stand-in)')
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

const plus = read(entry)
const functions = [...readFileSync(entry, 'utf8').matchAll(/^fn (\w+)\((\w+): Int, (\w+): Int\) -> Int/gm)]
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
