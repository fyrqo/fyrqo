/**
 * `import.meta.env` for `tsconfig.workers.json`: the Workers types have no `env` on `import.meta` (Bun's types add
 * it), and the build defines its reads (`builtInEnv`). Bun's shape, so code that compiles here compiles there.
 * Not in `tsconfig.json`, where Bun's own declaration is.
 */
interface ImportMetaEnv {
  [key: string]: string | undefined
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
