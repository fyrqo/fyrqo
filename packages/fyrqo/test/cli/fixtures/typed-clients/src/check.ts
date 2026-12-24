/**
 * Type assertions over the generated `.fyrqo/types/clients/*.d.ts`; `clients.test.ts` writes them from the fixture
 * documents and runs tsc on this app. Each `@ts-expect-error` is a misuse the types must refuse.
 */
import { type Clients, type ClientSchemas, createClient, createDataClient } from 'fyrqo/client'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Expect<T extends true> = T

type Shop = ClientSchemas['shop']
type Order = Shop['Order']
type Node = ClientSchemas['tree']['Node']

export type Checks = [
  // 3.0: `allOf` merges, `nullable`, enums by `$ref`, a map (`additionalProperties`).
  Expect<Equal<Order['id'], string>>,
  Expect<Equal<Order['status'], 'open' | 'paid' | 'shipped'>>,
  Expect<Equal<Order['coupon'], string | null | undefined>>,
  Expect<Equal<Order['meta'], { [key: string]: string }>>,
  Expect<Equal<Order['lines'][number], { sku: string; quantity: number }>>,
  // 3.1: `type: [..., 'null']`, `const`, a tuple, and a schema that contains itself.
  Expect<Equal<Node['parent'], number | null | undefined>>,
  Expect<Equal<Node['kind'], 'node' | undefined>>,
  Expect<Equal<Node['point'], [number, number] | undefined>>,
  Expect<Equal<Node['children'][number]['children'][number]['name'], string>>,
  Expect<Equal<Node['tags'], string | undefined>>,
  Expect<
    Equal<
      ClientSchemas['tree']['File']['folder'],
      ClientSchemas['tree']['Folder'] | undefined
    >
  >,
]

const shop = createClient<Clients['shop']>({ baseUrl: 'https://eu.shop.example/v2' })
const tree = createClient<Clients['tree']>({ baseUrl: 'https://tree.example/api' })
const users = createClient<Clients['users']>({ baseUrl: 'https://users.example' })

/** Calls the test really makes: it compares what they send with what the document asks for. */
export async function sent(options: { baseUrl: string; fetch: typeof fetch }): Promise<void> {
  const api = createClient<Clients['shop']>(options)
  const data = createDataClient<Clients['shop']>(options)
  // Each filter by the name it has on the wire; a list in one value as its text.
  const found = await api.get('/customers', {
    query: { 'created[gte]': 5, 'metadata[plan]': 'pro', 'expand[]': ['a', 'b'], fields: 'id,email' },
  })
  await api.get('/customers', { query: { created: 5, limit: 2, where: '{"id":1}' } })
  await api.get('/customers')
  // The body is optional, `id` is the server's to fill, and `password` never comes back.
  await api.post('/customers')
  const made = await api.post('/customers', { body: { email: 'a@b.co', password: 'x' } })
  await api.patch('/customers', {
    body: { email: null },
    headers: { 'content-type': 'application/merge-patch+json' },
  })
  // A file, and a form the client can't make from an object.
  const pdf = await data.post('/files', { body: { file: new Blob(['x']), name: 'x' } })
  const files = new FormData()
  files.append('files', new Blob(['x']))
  await data.put('/files', { body: files })
  type _ = [
    Expect<Equal<typeof found, Shop['Customer'][] | { retryAfter: number }>>,
    Expect<Equal<typeof made, { id: string; email: string; password?: string }>>,
    Expect<Equal<typeof pdf, Blob>>,
  ]
}

export async function refused(): Promise<void> {
  // @ts-expect-error: the client sends JSON, and the operation takes another type only.
  await shop.put('/customers', { body: { email: 'a@b.co' } })
  // @ts-expect-error: an object is written field by field.
  await shop.get('/customers', { query: { created: { gte: 5 } } })
  // @ts-expect-error: this list is one value.
  await shop.get('/customers', { query: { fields: ['id'] } })
  // @ts-expect-error: a GET has no body.
  await shop.get('/customers', { body: {} })
  // @ts-expect-error: `password` is required in what is sent.
  await shop.post('/customers', { body: { email: 'a@b.co' } })
  // @ts-expect-error: the plain client sends no file.
  await shop.post('/files', { body: { file: new Blob([]) } })
  // @ts-expect-error: nor a form.
  await shop.put('/files', { body: new FormData() })
}

export async function calls(): Promise<unknown[]> {
  // Path-level parameters (by `$ref`), an array query of enum values, the 2xx body.
  const order = await shop.get('/orders/{orderId}', {
    params: { orderId: 'o1' },
    query: { expand: ['items'] },
  })
  const created = await shop.post('/orders', {
    body: { lines: [{ sku: 'a', quantity: 1 }], payment: { kind: 'card', last4: '4242' } },
  })
  const page = await shop.get('/orders', { query: { page: 1, status: 'paid' } })
  const deleted = await shop.delete('/orders/{orderId}', { params: { orderId: 'o1' } })
  // Typed problems: a declared status narrows to its own body, by `$ref` to a response too.
  const r = await shop.delete('/orders/{orderId}', { params: { orderId: 'o1' }, throw: false })
  const shipped: string | undefined = !r.ok && r.status === 409 ? r.problem.shippedAt : undefined
  const missing = await shop.get('/orders/{orderId}', { params: { orderId: 'x' }, throw: false })
  const title: string | undefined =
    !missing.ok && missing.status === 404 ? missing.problem.title : undefined
  const node = await tree.get('/nodes/{id}', { params: { id: 1 } })
  const folder = await tree.put('/nodes/{id}', {
    params: { id: 1 },
    body: { name: 'root', children: [] },
  })
  // A Fyrqo app's own document: a field with a default may be left out by a caller.
  const user = await users.get('/api/users/{id}', { params: { id: 'u1' } })
  const made = await users.post('/api/users', { body: { id: 'u2', email: 'a@b.co' } })
  type _ = [
    Expect<Equal<typeof order, Order>>,
    Expect<Equal<typeof created, Order>>,
    Expect<Equal<typeof page.items, Order[]>>,
    Expect<Equal<typeof page.next, string | null | undefined>>,
    Expect<Equal<typeof deleted, undefined>>,
    Expect<Equal<typeof node, Node>>,
    Expect<Equal<typeof folder, ClientSchemas['tree']['Folder']>>,
    Expect<Equal<typeof user.email, string>>,
    Expect<Equal<typeof user.roles, ('admin' | 'user')[] | undefined>>,
    Expect<Equal<typeof made.id, string>>,
  ]

  // @ts-expect-error: a path the document doesn't have.
  await shop.get('/order')
  // @ts-expect-error: the path's params are required.
  await shop.get('/orders/{orderId}')
  // @ts-expect-error: `page` is a required query parameter.
  await shop.get('/orders', { query: { status: 'paid' } })
  // @ts-expect-error: not one of the enum's values.
  await shop.get('/orders', { query: { page: 1, status: 'lost' } })
  // @ts-expect-error: `lines` is required in the body.
  await shop.post('/orders', { body: { note: 'x' } })
  // @ts-expect-error: a payment is a card or an invoice.
  await shop.post('/orders', { body: { lines: [], payment: { kind: 'cash' } } })
  // @ts-expect-error: no PATCH on this path.
  await shop.patch('/orders', { body: {} })
  // @ts-expect-error: the id is an integer.
  await tree.get('/nodes/{id}', { params: { id: 'one' } })
  // @ts-expect-error: a child is a whole node.
  await tree.put('/nodes/{id}', { params: { id: 1 }, body: { name: 'a', children: [{}] } })
  // @ts-expect-error: one client's paths are not another's.
  await users.get('/orders', { query: { page: 1 } })
  return [shipped, title]
}
