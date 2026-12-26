/**
 * A stand-in for Duoryn's compiler: for `lib/prices.duo` of the guide it writes the types that the real one gives, and a
 * program that does nothing.
 */
import { writeFileSync } from 'node:fs'

const [command, ...args] = process.argv.slice(2)
const out = args[args.indexOf('-o') + 1] ?? ''
if (command === '--version') console.log('duoryn 0.0.0 (stand-in)')
else if (command === 'doc') {
  const total = { name: 'total', parameters: [{ name: 'order' }], result: 'Result<Total>', effects: [] }
  console.log(JSON.stringify({ ok: true, functions: [total] }))
} else if (!args.includes('--library')) writeFileSync(out, '#!/bin/sh\n')
else {
  writeFileSync(out, 'export default () => ({})\n')
  writeFileSync(out.replace(/\.js$/, '.wasm'), new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]))
  writeFileSync(
    out.replace(/\.js$/, '.d.ts'),
    `export interface Order {
  cents: number[];
  percent: number;
}

export interface OrderInput {
  cents: number[];
  percent?: number;
}

export interface Total {
  net: number;
  tax: number;
}

export default function load(module: WebAssembly.Module): {
  /** \`fn total(order: Order) -> Result<Total>\` */
  total(order: OrderInput): Total;
};
`,
  )
}
