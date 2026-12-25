/** Compiles the example of a rule as the file it stands for. */

import { emitModule, scanModule } from '../../src/compiler/rust/index.ts'
import type { Example, Place } from '../../src/compiler/targets/rule.ts'

const FILES: Readonly<Record<Place, string>> = {
  server: 'src/routes/api/x/+server.ts',
  endpoint: 'src/routes/api/x/+server.ts',
  page: 'src/routes/+page.tsx',
  component: 'src/routes/+page.tsx',
  module: 'src/lib/m.ts',
  hooks: 'src/hooks.ts',
  channel: 'src/channels/orders.ts',
  job: 'src/jobs/mail.ts',
  store: 'src/stores/cart.ts',
}

const CART = `import { computed, signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'
export const cart = defineStore('cart', () => {
  const items = signal([])
  const count = computed(() => items.value.length)
  const max = 3
  const add = (x) => { items.value = [...items.value, x] }
  return { items, count, max, add }
})`

const SERVER = [
  'defer',
  'endSessions',
  'error',
  'file',
  'json',
  'notFound',
  'paginate',
  'redirect',
  'revalidatePath',
  'sleep',
  'verifyWebhook',
]

/** The whole file that an example stands for. */
export function fileOf({ in: place, code }: Example): string {
  if (place === 'server')
    return `import { ${SERVER.join(', ')} } from 'fyrqo/server'
import { locale } from 'fyrqo/i18n'
import { useStore } from 'fyrqo/store'
import { cart } from './cart.ts'
const twice = (x) => x * 2
const load = async () => 1
export const GET = async (ctx) => {
  const xs = [3, 1], pairs = [['a', 1]], o = { a: 1 }, text = 'Ada', n = 3
  ${code}
  return json({})
}`
  if (place === 'page')
    return `import { Await, ErrorBoundary, For, Show } from 'fyrqo'
const Badge = () => <b>new</b>
export default function Page(props) {
  return <main>${code}</main>
}`
  return code
}

const KINDS = { AI: 'ai', BUCKET: 'r2', CACHE: 'kv', DB: 'd1' }

export function compileExample(example: Example, emit = emitModule, scan = scanModule): string {
  const id = FILES[example.in]
  return emit(scan(`/app/${id}`, id, fileOf(example)), {
    bindings: KINDS,
    rustExports: new Map([['prices.save$request', 'save']]),
    resolve: (_, from) => {
      if (from.includes('missing') || !from.startsWith('.')) return undefined
      const source = from.includes('cart') ? CART : 'export const price = 3'
      const file = `src/lib/${from.replace(/^[./]+/, '')}`
      return scan(`/app/${file}`, file, source)
    },
  })
}
