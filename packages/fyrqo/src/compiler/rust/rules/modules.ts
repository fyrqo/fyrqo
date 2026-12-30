/** What the Rust build says of a file as a whole: imports, exports, its top level, hooks and route options. */
import {
  inChannel,
  inComponent,
  inEndpoint,
  inHooks,
  inJob,
  inModule,
  internal,
  mistake,
  refused,
  refusedElsewhere,
} from '../../targets/rule.ts'

/** The drivers of `src/hooks.ts` that no option gives the generated Rust server, and what there is instead. */
const TS_ONLY_DRIVERS: ReadonlyMap<string, string> = new Map([
  [
    'queue',
    "For jobs in the app's database set `jobs.driver` to 'database'; that database can be a Rust driver.",
  ],
  [
    'pubsub',
    'A Rust server that you write yourself takes a broker with `App::builder().pubsub(…)`.',
  ],
])
/** What there is instead of the driver `name`, when no option gives it to the Rust server. */
export const insteadOfDriver = (name: string): string | undefined => TS_ONLY_DRIVERS.get(name)

export const MODULES = {
  syntax: mistake('code that does not parse', inModule('export const = 1'), (text: string) => text),
  javascript: internal('a file in JavaScript', (text: string) => text),
  unresolved: mistake(
    'an import of a file that is not there',
    inModule("import { a } from './missing.ts'\nexport const b = () => a"),
    (text: string) => text,
  ),
  rustExport: mistake(
    'a function that a crate does not export',
    inModule("import { missing } from 'rust:prices'\nexport const f = () => missing()"),
    (source: string, name: string) =>
      `"${source}" has no \`#[fyrqo::export]\` function \`${name}\`.`,
  ),
  noExport: refused(
    'an export without a Rust form',
    inModule("import { missing } from './prices.ts'\nexport const f = () => missing"),
    (source: string, name: string) => `"${source}" has no portable export \`${name}\`.`,
  ),
  runtimePair: mistake(
    '`runtime()` with a function that no crate has',
    inModule(
      "import { runtime } from 'fyrqo/server'\nexport const f = runtime({ ts: () => 1, rust: 'prices::missing' })",
    ),
    (path: string) =>
      `runtime(): \`${path}\` is not a \`#[fyrqo::export]\` function in the app's crates.`,
  ),
  wholeFile: refused(
    '`import * as name` of a JSON file or an image',
    inModule("import * as data from './data.json'\nexport const f = () => data"),
    () =>
      "`import * as` of a file is not portable. Import its value: `import data from './data.json'`.",
  ),
  topPattern: refused(
    'destructuring at the top level',
    inModule('const CONFIG = { limit: 3 }\nexport const { limit } = CONFIG'),
    () =>
      'Destructuring at the top level is not portable: declare each name, `const limit = CONFIG.limit`.',
  ),
  exportFrom: refused(
    '`export … from` in a route file, src/hooks.ts, a channel or a job',
    inEndpoint("export { GET } from './prices.ts'"),
    () =>
      'Re-exports (`export … from`) are not portable here: the build reads the exports of this file by name. Declare the export in this module.',
  ),
  exportAll: refused(
    '`export * from` in a route file, src/hooks.ts, a channel or a job',
    inEndpoint("export * from './prices.ts'"),
    () =>
      'Re-exports are not portable here: the build reads the exports of this file by name. Declare each export in this module.',
  ),
  exportImported: refused(
    'exporting an imported name in a route file, src/hooks.ts, a channel or a job',
    inEndpoint("import { price } from './prices.ts'\nexport { price as GET }"),
    (name: string) => `Re-export of \`${name}\` is not portable. Declare it in this module.`,
  ),
  exportWhole: refused(
    '`export * as name from`',
    inModule("export * as prices from './prices.ts'"),
    (from: string) =>
      `\`export * as\` makes an object of a whole module, which portable code can't hold. Export what is used of it by name: \`export { … } from '${from}'\`.`,
  ),
  exportFile: refused(
    '`export … from` of a JSON file or an image',
    inModule("export { default as data } from './data.json'"),
    () =>
      "`export … from` of a file is not portable. Import its value and export a constant: `import data from './data.json'`, `export const prices = data`.",
  ),
  exportAllOf: refused(
    '`export * from` of a package or of Fyrqo',
    inModule("export * from 'fyrqo/fmt'"),
    (from: string) =>
      `\`export * from '${from}'\` names nothing the Rust build could look up. Name what is used: \`export { … } from '${from}'\`.`,
  ),
  exportDefault: refused(
    'a default export that is not a function',
    inModule('export default { a: 1 }'),
    () => 'This default export is not portable: export it by a name, `export const config = …`.',
  ),
  topStatement: refused(
    'statements at the top level of a file',
    inModule("const PLANS = ['free']\nPLANS.push('team')\nexport const plans = () => PLANS"),
    (hint: string) =>
      `Only imports, exports, types and declarations are portable at the top level of a module: this would run when the module is loaded, which the Rust build has no code for. ${hint}`,
  ),
  importApp: refusedElsewhere(
    'an import of a file of the app for what it does',
    (from: string) =>
      `\`import '${from}'\` is there for what the module does when it is loaded, which the Rust build has no code for. Export a function from it, and call that in \`onStart\` of src/hooks.ts or where it is needed. If it defines a custom element, name the tag in \`elements\` (fyrqo.config.ts).`,
  ),
  importPackage: refused(
    'the import of a package for what it does',
    inModule("import 'dotenv/config'\nexport const a = 1"),
    (from: string) =>
      `\`import '${from}'\` is there for what the package does when it is loaded, which the Rust build does not have. If the browser needs it, import it in an island, or name its tag in \`elements\` (fyrqo.config.ts). For a server, do its work in a \`rust:\` function, or set \`portable: false\` (TS runtime only).`,
  ),
  drivers: refused(
    '`drivers` in src/hooks.ts',
    inHooks('export const drivers = { kv: () => null }'),
    () =>
      `\`drivers\` in src/hooks.ts are TS-runtime drivers. On the Rust runtime a driver is a Rust type implementing \`fyrqo::data::KvStore\`, \`Database\` or \`FileStore\` (see the Storage guide). Set \`data.<slot>.driver.rust\` to its factory path, such as \`my_store::driver\`. For an app that stays on the TS runtime set \`portable: false\`, or use the built-in drivers of the \`data\` options. The generated server has no such option for \`drivers.queue\` and \`drivers.pubsub\`. ${[...TS_ONLY_DRIVERS.values()].join(' ')}`,
  ),
  driversForm: refusedElsewhere(
    '`drivers` of an app with Rust drivers, in another form',
    () =>
      'Write `export const drivers = { kv, db, files, kvs: { cache } }` with explicit keys for a Rust build. A driver implementation can come from any TypeScript module.',
  ),
  driverOnlyTs: refusedElsewhere(
    'a driver that only TypeScript servers have',
    (name: string, instead: string) =>
      `drivers.${name} works on the TypeScript servers only: the generated Rust server takes none. ${instead} Or use portable: false for a TypeScript-only app.`,
  ),
  driverMissing: refusedElsewhere(
    'a driver without its Rust half',
    (name: string) =>
      `drivers.${name} has no Rust implementation. Set data.${name}.driver.rust to a factory in your crate, or use portable: false for a TypeScript-only app.`,
  ),
  hookFunction: refused(
    'a hook that is imported',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nimport { price } from './prices.ts'\nexport const before = [price]\nexport const GET = () => json({})",
    ),
    (name: string, list: string) =>
      `\`${name}\` in \`${list}\` must be a function declared in this module, or a \`#[fyrqo::${list}]\` function of a crate, to be portable.`,
  ),
  methodHook: refused(
    "a method's hook that is imported",
    inEndpoint(
      "import { json } from 'fyrqo/server'\nimport { route } from 'fyrqo/openapi'\nimport { price } from './prices.ts'\nexport const GET = route({ before: [price] }, async () => json({}))",
    ),
    (name: string, method: string) =>
      `\`${name}\` in \`${method}\`'s hooks must be a function declared in this module to be portable.`,
  ),
  hookNames: refused(
    'hooks that are not a list of names',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nexport const before = [() => {}]\nexport const GET = () => json({})",
    ),
    (name: string) =>
      `Name each hook in \`${name}\`: \`export const ${name} = [auth, background(audit)]\`, each a function of this module.`,
  ),
  optionConst: refused(
    'an option of a route that is not a `const`',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nexport let rateLimit = { limit: 5, window: 60 }\nexport const GET = () => json({})",
    ),
    (name: string) =>
      `The build reads \`${name}\` where it is written: \`export const ${name} = …\`, not a \`let\` or a function.`,
  ),
  optionLast: refused(
    'a spread, a computed key or the same key after an option of `route()`',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nimport { route } from 'fyrqo/openapi'\nconst check = () => {}\nconst more = { summary: 'Prices' }\nexport const GET = route({ before: [check], ...more }, async () => json({}))",
    ),
    (name: string) =>
      `This may replace \`${name}\`, which the build reads where it is written. Write \`${name}\` after it, once.`,
  ),
  ownFunction: refused(
    "a function of the app with the name of one of Fyrqo's",
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst route = (_: unknown, handler: () => unknown) => handler\nexport const GET = route({}, () => json({}))",
    ),
    (name: string, from: string) =>
      `The build reads \`${name}()\` as the one of ${from}, and this is another one. Give it another name, or import \`${name}\` from ${from}.`,
  ),
  hooksChanged: refused(
    'a list of hooks that is used elsewhere in its file',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst check = () => {}\nexport const before = [check]\nconst count = before.length\nexport const GET = () => json({ count })",
    ),
    (name: string) =>
      `The build reads \`${name}\` where it is written, so nothing else in the file can use or change it.`,
  ),
  hookAssigned: refused(
    'a hook that gets another value',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nlet n = 0\nfunction check() { n = 1 }\nexport const before = [check]\nexport const GET = () => { check = () => {}; return json({ n }) }",
    ),
    (name: string) =>
      `\`${name}\` is a hook: it can't get another value. Decide in the function itself.`,
  ),
  actionHooks: refused(
    "a page action's own hooks",
    inComponent(
      "import { route } from 'fyrqo/openapi'\nconst check = () => {}\nexport const action = route({ before: [check] }, async () => null)\nexport default function Page() { return <p>a</p> }",
    ),
    () =>
      "A page action's own `before` and `after` are not portable: export them from the page instead.",
  ),
  afterForm: refused(
    'an `after` hook with other parameters',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst log = (input) => {}\nexport const after = [log]\nexport const GET = () => json({})",
    ),
    () => 'Write an `after` hook as `({ ctx, response }) => …` to be portable.',
  ),
  afterNames: refused(
    'other members of what an `after` hook gets',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst log = ({ ctx, other }) => {}\nexport const after = [log]\nexport const GET = () => json({})",
    ),
    () => 'An `after` hook receives `{ ctx, response }`.',
  ),
  handleForm: refused(
    '`handle` with other parameters',
    inHooks('export const handle = async (input) => input.resolve(input.ctx)'),
    () => 'Write `handle` as `async ({ ctx, resolve }) => …` to be portable.',
  ),
  handleNames: refused(
    'other members of what `handle` gets',
    inHooks('export const handle = async ({ ctx, resolve, other }) => resolve(ctx)'),
    () => '`handle` receives `{ ctx, resolve }`.',
  ),
  contextPattern: refused(
    'the parameter of a handler taken as a list',
    inEndpoint("import { json } from 'fyrqo/server'\nexport const GET = ([kv]) => json({})"),
    () => 'Name the context, `(ctx) => …`, or the members you use: `({ params, cookies }) => …`.',
  ),
  jobRun: refused(
    "a job's `run` that is not written in the job",
    inJob(
      "import { job } from 'fyrqo/jobs'\nconst run = async () => {}\nexport default job({ run })",
    ),
    () => 'Write `run` in `job({ run(ctx, payload) { … } })` itself to be portable.',
  ),
  optionLiteral: refused(
    '`prerender`, `revalidate` and `cache` that are not literals',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst time = 60\nexport const revalidate = time\nexport const GET = () => json({})",
    ),
    (name: string, example: string) => `Write \`${name}\` as a literal: ${example}.`,
  ),
  rateLimit: refused(
    '`rateLimit` that is not a literal',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst limit = 5\nexport const rateLimit = { limit, window: 60 }\nexport const GET = () => json({})",
    ),
    () => 'Write `rateLimit` as a literal: `{ limit: 5, window: 60, key: "ip" }`.',
  ),
  rules: refused(
    '`rules` that are not a literal',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst all = {}\nexport const rules = all\nexport const GET = () => json({})",
    ),
    (why: string) =>
      `Write \`rules\` as a literal (${why}): \`{ cache: { public: true, maxAge: 60 }, rateLimit: { limit: 5, window: 60 } }\`.`,
  ),
  idempotent: refused(
    '`idempotent` that is not a literal',
    inEndpoint(
      "import { json } from 'fyrqo/server'\nconst ttl = 60\nexport const idempotent = { ttl }\nexport const POST = () => json({})",
    ),
    () => 'Write `idempotent` as `{}` or with a positive integer in seconds, e.g. `{ ttl: 3600 }`.',
  ),
  channelLimit: refused(
    'the limits of a channel that are not literals',
    inChannel(
      'const limit = 5\nexport const connections = { limit }\nexport function open(conn) {}',
    ),
    (name: string, shape: string) =>
      `Write \`${name}\` of a channel as a literal, in whole numbers: \`${shape}\`.`,
  ),
  wholeObject: refused(
    'an object with functions as a whole',
    inModule(
      'const sums = { twice: (n: number) => n * 2 }\nexport const all = () => Object.values(sums)',
    ),
    (name: string) =>
      `\`${name}\` holds functions, so it can't be used as a whole here. Call its functions where you need them, \`${name}.find(id)\`, and read its values by their names.`,
  ),
  instance: refused(
    'an instance of a class as plain data',
    inModule(
      'class Cart { constructor(readonly rows: number[]) {} }\nexport const names = () => Object.keys(new Cart([1]))',
    ),
    (name: string) =>
      `An instance of \`${name}\` is only passed on here where the code says its class: in a \`const\`, or as an argument for a parameter with the type \`${name}\`. Name the fields that you need: \`{ total: cart.total }\`.`,
  ),
} as const
