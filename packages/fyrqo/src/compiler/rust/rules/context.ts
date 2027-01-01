/** What the Rust build says of the request's context, bindings of a Worker, channels, answers and webhooks. */
import {
  inChannel,
  inEndpoint,
  inHooks,
  inModule,
  inPage,
  internal,
  mistake,
  type Refusal,
  refused,
  refusedElsewhere,
} from '../../targets/rule.ts'
import { NPM } from '../../targets/rules/language.ts'

/** What each binding kind is called in messages. */
export const KIND_NAMES: Record<string, string> = {
  kv: 'Workers KV',
  d1: 'D1',
  r2: 'R2',
  queue: 'Queues',
  durable_object: 'a Durable Object namespace',
  service: 'a service binding',
  ai: 'Workers AI',
  hyperdrive: 'Hyperdrive',
  analytics_engine: 'Analytics Engine',
  send_email: 'Email',
  rate_limiter: 'a rate limiter',
  secret_store: 'Secrets Store',
  assets: 'static assets',
  var: 'a var',
  secret: 'a secret',
  package: 'an object of `bindings`',
  other: 'a binding',
}

const CHANNEL =
  '`ctx.channels.<name>.to(room).emit(event, data)`, `.to(room).close(error(…))` and `.broadcast(event, data)`'
const VERIFY =
  'Portable `verifyWebhook` takes `ctx.request`, the secret (or a list of them) and an object literal of `tolerance` and `store` (`ctx.kv` or `false`).'

export const CONTEXT = {
  copied: refused(
    'the context as a value',
    'const a = [ctx]',
    () =>
      'The request context cannot be copied. Read fields on ctx directly and pass their values to helpers.',
  ),
  readDirectly: refused(
    'a store, the session or the request kept in a variable',
    'const a = ctx.kv',
    (name: string) =>
      `Read \`ctx.${name}\` directly on ctx. Await asynchronous operations at the call site.`,
  ),
  method: refused(
    'other methods of the session, cookies and the request',
    'const a = ctx.cookies.toString()',
    (which: string, method: string) =>
      `\`ctx.${which}.${method}()\` is not portable to the Rust runtime.`,
  ),
  storage: refused(
    'other methods of the stores and of jobs',
    "const a = await ctx.kv.list('a')",
    (method: string, api: string) => `\`ctx.${method}()\` is not part of the portable ${api} API.`,
  ),
  namedStorage: refused(
    'other methods of a named store',
    "const a = await ctx.kvs.cache.list('a')",
    (kind: string, method: string) =>
      `\`ctx.${kind}.<name>.${method}()\` is not part of the portable storage API.`,
  ),
  transaction: refused(
    '`ctx.db.transaction()`',
    'const a = await ctx.db.transaction(async (tx) => tx)',
    () =>
      '`ctx.db.transaction()` runs on the TS runtime only for now: use `ctx.db.batch([{ sql, params }, …])` for atomic writes (portable), or a `rust:` function with `Database::transaction`.',
  ),
  fileBody: refused(
    'a stored file other than as text or JSON',
    "const a = await ctx.files.get('a')",
    () =>
      'Read a file with `(await ctx.files.get(key))?.text()` or `.json()`: file bodies are text in Rust.',
  ),
  regenerate: mistake(
    '`regenerate()` with options that nothing waits for',
    "ctx.session.regenerate({ owner: 'a' })",
    () => '`regenerate()` with options must be awaited: `await ctx.session.regenerate(…)`.',
  ),
  endSessions: mistake(
    '`endSessions()` with other arguments',
    'await endSessions(ctx)',
    () => 'Portable `endSessions` takes the context and the owner: `(ctx, id)`.',
  ),
  functionField: refused(
    'a function of the context kept in a variable',
    'const set = ctx.setHeader',
    (name: string) =>
      `Call \`ctx.${name}(…)\` where you need it: portable code can't keep a function in a variable.`,
  ),
  signal: refused(
    '`ctx.signal` other than for a `fetch`',
    'const { signal } = ctx',
    () =>
      '`ctx.signal` is portable as the `signal` of a `fetch`: the Rust runtime ends a run that is out of time where it waits.',
  ),
  headMember: refused(
    'the request in `head`',
    {
      in: 'component',
      code: 'export const head = ({ cookies }) => ({ title: cookies })\nexport default function Page() { return <p>a</p> }',
    },
    (member: string) =>
      `\`head\` has no \`${member}\` on the Rust runtime: return what it needs from the loader, and read it from \`data\`.`,
  ),
  hookBinding: refused(
    "a Worker's binding in `env` of a hook",
    inHooks('const f = (a) => a\nexport function onStart({ env }) { f(env.CACHE) }'),
    (name: string, kind: string) =>
      `\`env.${name}\` (${KIND_NAMES[kind] ?? 'a binding'}) is not portable: on the Rust runtime \`env\` holds vars and secrets. Use the stores \`onStart\` and \`onStop\` get, or a \`rust:\` function.`,
  ),
  deferAsync: internal(
    '`ctx.defer()` in a function that is not async',
    () => '`ctx.defer` is portable in async functions.',
  ),
  deferNothing: mistake(
    '`ctx.defer()` without work',
    'ctx.defer()',
    () => '`ctx.defer` takes the work to run.',
  ),
  deferParameters: mistake(
    '`ctx.defer()` with a function that has parameters',
    'ctx.defer(async (a) => {})',
    () => 'The function given to `ctx.defer` takes no parameters.',
  ),
  deferChanges: refused(
    '`ctx.defer()` or `computed()` with a variable that changes after that',
    'let a = 1; ctx.defer(async () => { await load(a) }); a = 2',
    (name: string, computed = false) =>
      computed
        ? `\`${name}\` changes after this \`computed()\` is made, which would show the value from before. Put it after the last change.`
        : `\`${name}\` changes after this function is made, which runs later and would see that. Give it a copy: \`const now = ${name}\`.`,
  ),
  contextFirst: mistake(
    'an endpoint of a crate called without the context',
    inModule(
      "import { save$request as save } from 'rust:prices'\nexport const f = async () => await save(3)",
    ),
    (name: string) => `\`${name}\` takes the \`ctx\` first.`,
  ),
  needsContext: refused(
    'code that needs the request where there is none',
    inModule(
      "import { revalidatePath } from 'fyrqo/server'\nexport const f = async () => await revalidatePath('/')",
    ),
    () => 'This needs the request context (`ctx`).',
  ),
  nameMembers: refused(
    'the rest of the context in one variable',
    'const { url, ...rest } = ctx',
    () => 'Name each member you take from the context.',
  ),
  connection: refused(
    'other members of a connection',
    inChannel('export function open(conn) { const a = [conn.socket] }'),
    (name: string) => `\`conn.${name}\` is not part of the portable connection API.`,
  ),
  connectionMethod: refused(
    'other methods of a connection',
    { in: 'channel', code: 'export function open(conn) { conn.ping() }' },
    (name: string) => `\`conn.${name}()\` is not part of the portable connection API.`,
  ),
  connectionName: refused(
    'a connection taken apart in the parameter',
    { in: 'channel', code: 'export function open({ id }) { console.log(id) }' },
    () => 'Name the connection parameter (`conn`).',
  ),
  channelName: refused(
    'a channel named when the code runs',
    "ctx.channels[text].broadcast('a')",
    () => `Name the channel in the code: ${CHANNEL}.`,
  ),
  closeReason: refused(
    'the reason of `close()` in a variable',
    "ctx.channels.orders.to('a').close(o)",
    () => "Write the reason in the call: `close(error(401, 'Signed out'))`.",
  ),
  channelMethod: refused(
    'other methods of a channel',
    "ctx.channels.orders.rooms('a')",
    (method: string) => `\`${method}\` of a channel is only portable as ${CHANNEL}.`,
  ),
  roomMethod: refused(
    'other methods of a room',
    "ctx.channels.orders.to('a').size()",
    (method: string) => `\`${method}\` of a room is not portable: it has \`emit\` and \`close\`.`,
  ),
  binding: refused(
    'a KV, D1, R2 or queue binding as a value',
    'const a = ctx.platform.env.CACHE',
    (name: string, what: string) =>
      `\`platform.env.${name}\` (${what}) is only portable in an awaited call (\`await platform.env.${name}.get(…)\`…).`,
  ),
  otherBinding: refused(
    'other bindings of a Worker',
    'const a = ctx.platform.env.AI',
    (name: string, what: string) =>
      `\`platform.env.${name}\` (${what}) is not portable: call it from a \`rust:\` function with \`Bindings\`, or keep this route on the TS runtime.`,
  ),
  bindingMethod: refused(
    'other methods of a binding',
    "const a = await ctx.platform.env.CACHE.list('a')",
    (name: string, method: string, kind: string) =>
      `\`platform.env.${name}.${method}()\` (${KIND_NAMES[kind]}) is not portable: call it from a \`rust:\` function with \`Bindings\`, or keep this route on the TS runtime.`,
  ),
  bindingOptions: refused(
    'other options of a binding',
    "const a = await ctx.platform.env.CACHE.put('a', 'b', { metadata: o })",
    (known: string) =>
      `Only \`${known}\` is portable here: call the binding from a \`rust:\` function.`,
  ),
  packageBinding: refusedElsewhere(
    'an object of the `bindings` option',
    (name: string) =>
      `\`platform.env.${name}\` comes from \`bindings\`, and the object is JavaScript.`,
  ),
  unknownBinding: mistake(
    'a binding that wrangler.jsonc does not have',
    "const a = await ctx.platform.env.OTHER.get('a')",
    (name: string) =>
      `\`platform.env.${name}\` is not a binding \`fyrqo sync\` found: add it to wrangler.jsonc and run \`fyrqo sync\`.`,
  ),
  firstColumn: refused(
    '`.first(column)` of D1',
    "const a = await ctx.platform.env.DB.prepare('select 1').first('a')",
    () => '`.first(column)` is not portable: use `.first()` and read the column.',
  ),
  kvType: refused(
    'other types of `KV.get`',
    "const a = await ctx.platform.env.CACHE.get('a', 'stream')",
    () => "Only the `'text'` and `'json'` types of `KV.get` are portable.",
  ),
  kvKeys: refused(
    '`KV.get` of several keys',
    "const a = await ctx.platform.env.CACHE.get(['a', 'b'])",
    () =>
      'One key at a time is portable: `await Promise.all([KV.get(a), KV.get(b)])` reads several.',
  ),
  r2Body: refused(
    'an R2 object other than as text or JSON',
    "const a = await ctx.platform.env.BUCKET.get('a')",
    (name: string) =>
      `Read an R2 object with \`(await platform.env.${name}.get(key))?.text()\` or \`.json()\`: bodies are text in Rust.`,
  ),
  // Answers.
  responseChange: refused(
    'changing a response other than by its headers',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst log = ({ ctx, response }) => { const a = [response.status] }\nexport const after = [log]\nexport const GET = () => json({})",
    ),
    () => 'Only `response.headers.set(name, value)` is portable on a response.',
  ),
  answerValue: refused(
    '`error()`, `notFound()` and `redirect()` as a value',
    'const a = [notFound()]',
    (name: string, orReturned: string) =>
      `\`${name}()\` must be thrown${orReturned}: \`throw ${name}(…)\`.`,
  ),
  jsonValue: refused(
    '`json()` as a value',
    'const a = [json(o)]',
    () => '`json()` is only portable as the return value of an endpoint.',
  ),
  returnsNothing: mistake(
    'an endpoint that returns nothing',
    inEndpoint('export const GET = (ctx) => { return }'),
    () => 'Endpoints return a Response: `json(data)`, `new Response(body)`...',
  ),
  fileAnswer: refused(
    '`file()` with something else than a response',
    inEndpoint("import { file } from 'fyrqo/openapi'\nexport const GET = (ctx) => file(ctx.url)"),
    () =>
      'A portable file download wraps a Response, for example file(new Response(text), { range:true }).',
  ),
  answer: refused(
    'an endpoint that returns another value',
    'return o',
    () =>
      'Endpoints return `json(data)`, `Response.json(data)`, `new Response(body, init)`, `file`, `paginate`, `stream`, `problem`, `redirect`, `error` or `notFound` in portable code. Throw an answer a variable holds or a function of yours gives.',
  ),
  resolveAwait: mistake(
    '`resolve(ctx)` that nothing waits for',
    inHooks(
      'export const handle = async ({ ctx, resolve }) => { const a = [resolve(ctx)]; return resolve(ctx) }',
    ),
    () => '`resolve(ctx)` must be awaited: `await resolve(ctx)`.',
  ),
  resolveKept: mistake(
    '`resolve(ctx)` kept before it is there',
    inHooks(
      'export const handle = async ({ ctx, resolve }) => { const a = resolve(ctx); return a }',
    ),
    () => '`resolve(ctx)` must be awaited.',
  ),
  mustAwait: mistake(
    'an async function of Fyrqo that nothing waits for',
    "const a = [revalidatePath('/')]",
    (name: string) => `\`${name}()\` must be awaited: \`await ${name}(…)\`.`,
  ),
  deferValue: mistake(
    '`defer()` without a value',
    'const a = defer()',
    () => '`defer()` needs a value.',
  ),
  deferOutside: refused(
    '`defer()` outside a loader',
    {
      in: 'module',
      code: "import { defer } from 'fyrqo/server'\nexport const f = (a: string) => ({ a: defer(a) })",
    },
    () => '`defer()` is only portable in async code (loaders).',
  ),
  // Webhooks.
  webhook: mistake(
    '`verifyWebhook()` with other arguments',
    "const a = await verifyWebhook(o, 'key')",
    () => VERIFY,
  ),
  webhookOptions: refused(
    'the options of `verifyWebhook()` in a variable',
    "const a = await verifyWebhook(ctx.request, 'key', o)",
    () => `${VERIFY} Write the options in the call.`,
  ),
  webhookOption: mistake(
    'another option of `verifyWebhook()`',
    "const a = await verifyWebhook(ctx.request, 'key', { retries: 2 })",
    (key: string) => `\`${key}\` is not a \`verifyWebhook\` option. ${VERIFY}`,
  ),
  webhookStore: refused(
    "an app's own store for `verifyWebhook()`",
    "const a = await verifyWebhook(ctx.request, 'key', { store: o })",
    () =>
      "A portable `store` is `ctx.kv` or `false`: a store of the app's own is TS-only (`portable: false`), or a `rust:` function.",
  ),
  webhookSpread: refused(
    'spread arguments of `verifyWebhook()` and `sign()`',
    'const a = await verifyWebhook(...xs)',
    (name: string) => `\`${name}(...args)\` is not portable.`,
  ),
  webhookMore: mistake(
    'more than three arguments of `verifyWebhook()`',
    "const a = await verifyWebhook(ctx.request, 'key', {}, 1)",
    (name: string) => `\`${name}\` takes three arguments at most.`,
  ),
  webhookLess: mistake(
    '`verifyWebhook()` without a secret',
    'const a = await verifyWebhook(ctx.request)',
    (name: string, first: string) => `\`${name}\` needs a ${first} and a secret.`,
  ),
  page: refused(
    "the page's locale and preferences in a handler",
    'const a = locale()',
    (name: string) =>
      `\`${name}\` reads the page's locale and preferences: use it in components (loaders and endpoints have \`ctx.locale\`).`,
  ),
  otherFormat: mistake(
    'a name that `fyrqo/fmt` does not have',
    {
      in: 'module',
      code: "import { money } from 'fyrqo/fmt'\nexport const f = (n: number) => money(n)",
    },
    (name: string) => `\`${name}\` is not in fyrqo/fmt.`,
  ),
  browserOnly: refused(
    'functions of `fyrqo/i18n` for the browser',
    {
      in: 'module',
      code: "import { setLocale } from 'fyrqo/i18n'\nexport const f = () => setLocale('en')",
    },
    (name: string) => `\`${name}()\` from fyrqo/i18n runs in the browser only.`,
  ),
  liveTranslation: refused(
    'translation of pages while they are served',
    {
      in: 'module',
      code: "import { mozilla } from 'fyrqo/i18n'\nexport const f = () => mozilla()",
    },
    (name: string) =>
      `\`${name}()\` from fyrqo/i18n runs on servers in TypeScript. A server in Rust has its texts from the catalogs.`,
  ),
  messageFile: mistake(
    '`message()` in a file that is not searched for messages',
    {
      in: 'module',
      code: "import { message } from 'fyrqo/i18n'\nexport const f = () => message('Hello')",
    },
    () =>
      '`message()` is found in .tsx files and in those `i18n.scripts` names. Add this file there.',
  ),
  literalAdded: internal(
    'what the compiler adds to a call',
    (name: string, type: string) =>
      `\`${name}()\` takes a ${type} literal here (added by the compiler).`,
  ),
  messageSource: internal(
    'a compiled message',
    () => '`m()` takes the id and source the compiler adds.',
  ),
  messageTags: internal(
    "a compiled message's tags",
    () => '`m()` takes its tags as an array of functions.',
  ),
  messageTag: internal(
    'a tag of a compiled message',
    () => 'A message tag is a function: `(children) => <b>{children}</b>`.',
  ),
} as const

/** The rule for `platform.env.NAME` that can't be compiled to Rust as used. */
export function notPortableBinding(name: string, kind: string): Refusal {
  if (kind === 'package') return CONTEXT.packageBinding(name)
  const what = KIND_NAMES[kind] ?? 'a binding'
  return kind === 'kv' || kind === 'd1' || kind === 'r2' || kind === 'queue'
    ? CONTEXT.binding(name, what)
    : CONTEXT.otherBinding(name, what)
}

export const COMPONENTS = {
  call: refused(
    'a component called as a function',
    inPage('{Badge({})}'),
    () => 'Call components with JSX (`<Name />`), not as functions.',
  ),
  islandOnly: refused(
    '`signal()`, `computed()` and `effect()` in server code',
    inModule("import { signal } from 'fyrqo'\nexport const f = () => signal(0)"),
    (name: string) => `\`${name}()\` only belongs in islands.`,
  ),
  computedFunction: internal(
    '`computed()` without a function',
    () => '`computed()` needs a function.',
  ),
  accessor: mistake(
    'an item of a keyed `<For>` that is not called',
    inPage('<For each={[1]} key={(x) => x}>{(x) => <p>{x}</p>}</For>'),
    (name: string) => `\`${name}\` is an accessor in a keyed \`<For>\`: call it, \`${name}()\`.`,
  ),
  jsxOutside: refused(
    'JSX outside a component',
    {
      in: 'component',
      code: 'export const title = <b>a</b>\nexport default function Page() { return <p>{title}</p> }',
    },
    () => 'JSX is only portable inside components.',
  ),
  npm: refused(
    'components of npm packages',
    {
      in: 'component',
      code: "import { Chart } from 'some-charts'\nexport default function Page() { return <Chart /> }",
    },
    (name: string, source: string) => `<${name}> comes from "${source}". ${NPM}`,
  ),
  inner: refused(
    'a component defined inside a function',
    {
      in: 'component',
      code: 'export default function Page() { const Row = () => <i>a</i>; return <Row /> }',
    },
    (name: string) =>
      `<${name}> is defined inside a function: move it to the top level of the module.`,
  ),
  unknown: refused(
    'a value rendered as a component',
    { in: 'component', code: 'const Row = 3\nexport default function Page() { return <Row /> }' },
    (name: string) => `<${name}> is not a component portable code can render.`,
  ),
  unsupported: internal(
    'other components of Fyrqo',
    (name: string) => `<${name}> is not supported.`,
  ),
  awaitValue: mistake(
    '`<Await>` without a value',
    inPage('<Await>{(a) => <p>{a}</p>}</Await>'),
    () => '<Await> needs a `value`.',
  ),
  awaitRender: mistake(
    '`<Await>` without a render function',
    inPage('<Await value={1}><p>a</p></Await>'),
    () => '<Await> needs a render function child: `{(value) => …}`.',
  ),
  awaitError: mistake(
    '`error` of `<Await>` that is not a function',
    inPage('<Await value={1} error={3}>{(a) => <p>{a}</p>}</Await>'),
    () => '`error` must be a function.',
  ),
  showWhen: mistake(
    '`<Show>` without `when`',
    inPage('<Show><p>a</p></Show>'),
    () => '<Show> needs `when`.',
  ),
  forEach: mistake(
    '`<For>` without `each`',
    inPage('<For>{(a) => <p>{a}</p>}</For>'),
    () => '<For> needs `each`.',
  ),
  forRender: mistake(
    '`<For>` without a render function',
    inPage('<For each={[1]}><p>a</p></For>'),
    () => '<For> needs a render function child: `{(item, i) => …}`.',
  ),
  forNames: refused(
    'an item of a keyed `<For>` taken apart in the parameter',
    inPage('<For each={[{ a: 1 }]} key={(x) => x.a}>{({ a }) => <p>{a}</p>}</For>'),
    () => 'With `key`, `<For>` passes accessors: name them, as in `(todo) => todo().title`.',
  ),
} as const
