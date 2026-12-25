/** What the Rust build says of stores (`defineStore`, `useStore`, `preference`): their definition and their use. */
import { type Example, inModule, inStore, mistake, refused } from '../../targets/rule.ts'

const PORTABLE =
  'A store is portable through its fields (`.value`, `.peek()`), computeds, getters, plain values and synchronous actions, and `$id`, `$snapshot()`, `$patch()` and `$reset()`.'
const KEEP_CODE = 'Keep the code that needs it on the TS runtime with `portable: false`.'
const KEEP_STORE = 'Keep this store on the TS runtime with `portable: false`.'
const SETUP =
  "A store's setup is portable as `const` signals, computeds, functions and values, then `return { … }`."

/** A store with this setup, and with these options. */
const defined = (setup: string, options = ''): Example =>
  inStore(
    `import { computed, effect, signal } from 'fyrqo'\nimport { defineStore, resource } from 'fyrqo/store'\nexport const cart = defineStore('cart', ${setup}${options && `, ${options}`})`,
  )
const ITEMS = '() => { const items = signal([]); return { items } }'

export const STORES = {
  id: mistake(
    'a store without its id as text',
    inStore(
      "import { defineStore } from 'fyrqo/store'\nconst id = 'cart'\nexport const cart = defineStore(id, () => ({}))",
    ),
    () => '`defineStore()` takes its id as a string literal.',
  ),
  setup: refused(
    "a store's setup in a variable",
    defined('make'),
    () => '`defineStore()` takes its setup as a function written in place.',
  ),
  asyncSetup: refused(
    'an async setup of a store',
    defined('async () => ({ a: 1 })'),
    () => `An async setup is not portable. ${KEEP_STORE}`,
  ),
  computedForm: refused(
    '`computed()` in a store with a function made elsewhere',
    defined('() => { const a = computed(count); return { a } }'),
    () => '`computed()` in a store takes a function of no arguments, written in place.',
  ),
  otherBuiltin: refused(
    '`resource()`, `effect()` and `reactive()` in a store',
    defined('() => { const a = resource(() => 1); return { a } }'),
    (name: string) => `\`${name}()\` in a store is not portable yet. ${KEEP_STORE}`,
  ),
  asyncAction: refused(
    'async actions of a store',
    defined('() => { async function save() {}; return { save } }'),
    (name: string) =>
      `\`${name}\` is async: async actions (and \`$queue\`) are not portable yet; an action runs on the Rust runtime when it is synchronous. ${KEEP_STORE}`,
  ),
  setupVariable: refused(
    "`let` in a store's setup",
    defined('() => { let a = 1; return { b: a } }'),
    (kind: string) => `\`${kind}\` in a store's setup is not portable: ${SETUP}`,
  ),
  setupPattern: refused(
    "destructuring in a store's setup",
    defined('() => { const [a] = [1]; return { b: a } }'),
    () => SETUP,
  ),
  setupStatement: refused(
    "other statements in a store's setup",
    defined('() => { if (true) {} return { a: 1 } }'),
    () => `${SETUP} Effects and other statements are not portable yet. ${KEEP_STORE}`,
  ),
  setupReturn: refused(
    "a store's setup that returns a variable",
    defined('() => { const a = signal(1); return a }'),
    () => `${SETUP} Return an object literal.`,
  ),
  setupKeys: refused(
    'spreads, computed keys and setters in what a store returns',
    defined('() => { const a = { b: 1 }; return { ...a } }'),
    () => `Spreads, computed keys and setters in a store's object are not portable. ${KEEP_STORE}`,
  ),
  setupName: refused(
    'a store that returns a name from outside its setup',
    defined('() => ({ a: LIMIT })'),
    (name: string) => `\`${name}\` must be declared in the store's setup.`,
  ),
  setupNothing: mistake(
    "a store's setup that returns nothing",
    defined('() => { const a = signal(1) }'),
    () => `${SETUP} It returns nothing.`,
  ),
  options: refused(
    "a store's options in a variable",
    defined(ITEMS, 'options'),
    () => "A store's options are portable as an object literal.",
  ),
  optionKeys: refused(
    'spread and computed options of a store',
    defined(ITEMS, '{ ...options }'),
    () => "A store's options are portable as plain keys.",
  ),
  optionLiteral: refused(
    "a store's option that is not a literal",
    defined(ITEMS, '{ scope: where }'),
    (name: string) => `\`${name}\` is portable as a literal.`,
  ),
  scope: mistake(
    'an unknown scope of a store',
    defined(ITEMS, "{ scope: 'world' }"),
    () => '`scope` is request, session, app or browser.',
  ),
  history: refused(
    '`history` of a store',
    defined(ITEMS, '{ history: true }'),
    () => `\`history\` (undo and redo) is not portable yet. ${KEEP_STORE}`,
  ),
  sessionSchema: refused(
    '`schema` of a session store',
    defined(ITEMS, "{ scope: 'session', schema: {} }"),
    () =>
      `\`schema\` on a \`session\` store is not portable yet: the Rust runtime reads its copy unchecked. ${KEEP_STORE}`,
  ),
  savedBy: refused(
    'an app store that a driver saves',
    defined(ITEMS, "{ scope: 'app', persist: { storage: driver() } }"),
    () =>
      `An \`app\` store saved by a \`persist.storage\` driver is not portable yet: on the Rust runtime it would live in memory only. ${KEEP_STORE}`,
  ),
  unknownOption: mistake(
    'an unknown option of a store',
    defined(ITEMS, '{ colour: 1 }'),
    (name: string) => `\`${name}\` is not a store option the Rust build knows.`,
  ),
  handoffFields: refused(
    'fields of `handoff` that are not written as text',
    defined(ITEMS, '{ handoff: [field] }'),
    () => '`handoff` lists fields as string literals.',
  ),
  handoff: refused(
    '`handoff` in a variable',
    defined(ITEMS, '{ handoff: fields }'),
    () => '`handoff` is portable as `true`, `false` or a list of fields.',
  ),
  sync: mistake(
    '`sync` that is not true or false',
    defined(ITEMS, "{ scope: 'app', sync: 'yes' }"),
    () => '`sync` is `true` or `false`.',
  ),
  version: refused(
    '`persist.version` in a variable',
    defined(ITEMS, "{ scope: 'session', persist: { version: latest } }"),
    () => '`persist.version` is portable as a number literal.',
  ),
  preferenceName: mistake(
    '`preference()` without its name as text',
    inStore(
      "import { preference } from 'fyrqo/store'\nconst name = 'theme'\nexport const theme = preference(name, ['light', 'dark'])",
    ),
    () => '`preference()` takes its name as a string literal.',
  ),
  preferenceValue: refused(
    'a preference without `.value`',
    inStore(
      "import { preference } from 'fyrqo/store'\nconst theme = preference('theme', ['light', 'dark'])\nexport const f = () => [theme]",
    ),
    (name: string) => `Read a preference's value: \`${name}.value\`.`,
  ),
  whole: refused(
    'a store taken apart or read by a computed name',
    'const { items } = useStore(cart)',
    () => 'Keep the store whole: `const cart = useStore(def)`, then `cart.field.value`.',
  ),
  keep: refused(
    '`useStore()` that is not kept in a `const`',
    'const a = [useStore(cart)]',
    () => 'Keep the store in a `const`: `const cart = useStore(def)`, then `cart.field.value`.',
  ),
  constant: refused(
    '`defineStore()` inside a function',
    inModule(
      "import { defineStore } from 'fyrqo/store'\nexport const f = () => [defineStore('a', () => ({}))]",
    ),
    () => 'A store is portable as a module constant: `export const cart = defineStore(…)`.',
  ),
  definition: refused(
    'a store definition as a value',
    'const a = [cart]',
    (name: string) =>
      `\`${name}\` is a store definition: get its instance with \`useStore(${name})\`.`,
  ),
  value: refused(
    'a store as a value',
    'const store = useStore(cart); const a = [store]',
    (name: string) =>
      `\`${name}\` is a store: read its members (\`${name}.field.value\`), it can't be passed whole. ${PORTABLE}`,
  ),
  ownName: refused(
    "a store's own signal without `.value`",
    defined('() => { const a = signal(1); const b = computed(() => [a]); return { a, b } }'),
    (name: string) =>
      `\`${name}\` belongs to the store: read it with \`.value\`, or call it. ${PORTABLE}`,
  ),
  member: refused(
    '`$subscribe`, `$undo` and other `$` members of a store',
    'const store = useStore(cart); store.$subscribe(() => {})',
    (name: string, id: string) =>
      `\`${name}\` of a store is not portable yet (store '${id}'). ${PORTABLE} ${KEEP_CODE}`,
  ),
  noMember: mistake(
    'a member that a store does not have',
    'const store = useStore(cart); const a = store.missing.value',
    (id: string, name: string) => `Store '${id}' has no \`${name}\`.`,
  ),
  valueOf: mistake(
    "`.value` of a store's function",
    defined(
      '() => { const a = signal(1); const f = () => {}; const b = computed(() => f.value); return { a, f, b } }',
    ),
    () => '`.value` reads a signal or a computed of the store.',
  ),
  noValue: mistake(
    '`.value` of a plain value of a store',
    'const store = useStore(cart); const a = store.max.value',
    (name: string, id: string) => `\`${name}\` of store '${id}' has no \`.value\`.`,
  ),
  computedKey: refused(
    'computed keys on a store',
    'const store = useStore(cart); const a = store[text]',
    () => `Computed keys on a store are not portable. ${PORTABLE}`,
  ),
  readValue: refused(
    "a member of a store's own signal without `.value`",
    defined('() => { const a = signal([1]); const b = computed(() => a.length); return { a, b } }'),
    () => `Read a signal or a computed of the store with \`.value\`. ${PORTABLE}`,
  ),
  actionValue: refused(
    'an action of a store as a value',
    'const store = useStore(cart); const a = [store.add]',
    (name: string) => `\`${name}\` is an action: call it. ${PORTABLE}`,
  ),
  signalValue: refused(
    "a store's signal without `.value`",
    'const store = useStore(cart); const a = [store.items]',
    (name: string, id: string) =>
      `\`${name}\` of store '${id}' is a signal: read \`.value\`. ${PORTABLE}`,
  ),
  arguments: mistake(
    'arguments of `.peek()`',
    'const store = useStore(cart); const a = store.items.peek(1)',
    (max: string) => `This takes ${max} at most here.`,
  ),
  spread: refused(
    'spread arguments of an action of a store',
    'const store = useStore(cart); store.add(...xs)',
    () => 'Spread arguments are not portable.',
  ),
  notFunction: mistake(
    "calling a store's own value",
    defined('() => { const a = signal(1); const f = () => a(); return { a, f } }'),
    (name: string) => `\`${name}\` is not a function of the store. ${PORTABLE}`,
  ),
  readsOnly: refused(
    'an action called from a computed',
    defined(
      '() => { const a = signal(1); const f = () => { a.value = 2 }; const b = computed(() => f()); return { a, f, b } }',
    ),
    () => 'A computed or a getter only reads: an action is called from an action.',
  ),
  update: refused(
    "`.update()` of a store's signal",
    defined(
      '() => { const a = signal(1); const f = () => { a.update((x) => x) }; return { a, f } }',
    ),
    () =>
      'Write the new value: `items.value = next` (`signal.update` is not portable in a store yet).',
  ),
  ownMethod: refused(
    "other methods of a store's own names",
    defined('() => { const a = signal(1); const f = () => { a.subscribe(1) }; return { a, f } }'),
    (method: string) => `\`.${method}()\` is not portable on a store's own names. ${PORTABLE}`,
  ),
  notAction: mistake(
    "calling a store's value",
    'const store = useStore(cart); store.max()',
    (name: string, id: string) => `\`${name}\` of store '${id}' is not a function.`,
  ),
  writeSignal: mistake(
    'writing something else than a signal in a store',
    defined('() => { const a = 1; const f = () => { a.value = 2 }; return { a, f } }'),
    () => 'Only a signal of the store can be written.',
  ),
  writeReads: refused(
    'writing in a computed of a store',
    defined(
      '() => { const a = signal(1); const b = computed(() => { a.value = 2; return 1 }); return { a, b } }',
    ),
    () => 'A computed or a getter only reads: write in an action.',
  ),
  notSignal: mistake(
    "writing a store's value that is no signal",
    'const store = useStore(cart); store.max.value = 2',
    (name: string, id: string) => `\`${name}\` of store '${id}' is not a signal.`,
  ),
  operator: refused(
    "the bitwise assignments of a store's signal",
    'const store = useStore(cart); store.items.value |= 2',
    (operator: string) => `\`${operator}\` is not portable on a store's signal.`,
  ),
  useExtra: mistake(
    'a third argument of `useStore()`',
    'const store = useStore(cart, {}, 1)',
    () => '`useStore` takes a store and `{ key }`.',
  ),
  useDefinition: mistake(
    '`useStore()` of something else than a store',
    'const store = useStore(o)',
    () => '`useStore()` takes a store definition (`defineStore`) by its name.',
  ),
  useOptions: refused(
    'other options of `useStore()`',
    'const store = useStore(cart, { scope: 1 })',
    () => '`useStore(def, options)` is portable with `{ key }` only.',
  ),
  useWhere: refused(
    '`useStore()` in a function without the request',
    inModule(
      "import { useStore } from 'fyrqo/store'\nimport { cart } from './cart.ts'\nexport function f() { const store = useStore(cart); return store.items.value }",
    ),
    () =>
      '`useStore()` is portable in components, loaders, actions, endpoints and hooks, which have the request.',
  ),
  builtinHere: refused(
    '`effect()` and `onCleanup()` in a store',
    defined(
      '() => { const a = signal(1); const f = () => { effect(() => a.value) }; return { a, f } }',
    ),
    (name: string) =>
      `\`${name}()\` in a store is not portable yet: write it in an action, or keep the store on the TS runtime with \`portable: false\`.`,
  ),
} as const
