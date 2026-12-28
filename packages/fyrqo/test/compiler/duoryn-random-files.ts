/** Random programs that are spread over files which import each other. */
import { type Case, HEAD, MAYBES, OPENED } from './duoryn-random.ts'

/** Every declaration of `code` for other files. */
const exported = (code: string): string =>
  code.replace(/^(?=(interface|const|function) )/gm, 'export ')

/** The names of the values in `code` that begin a line. */
const declared = (code: string): string[] =>
  [...code.matchAll(/^(?:const|function) (.*)$/gm)].flatMap(([, line = '']) =>
    [...line.matchAll(/(?:^|, )(\w+)(?=: \w+ =|: \w+\[\] =| = |\()/g)].map(([, name = '']) => name),
  )

/**
 * The same functions in several files that import each other: half of them in one of their own, what they share in
 * another one, and all of that through a file which has nothing but `export … from`.
 */
export function inFiles(cases: readonly Case[]): { source: string; more: Record<string, string> } {
  const limit = 'const LIMIT = 2.5 * 4\n'
  const shared = `${HEAD.replace(limit, '')}${OPENED}${MAYBES.join('\n')}\n`
  const names = declared(shared)
  // `clip` goes by another name on its way, and `LIMIT` comes from the file that imports all others.
  const taken = names.map((name) => (name === 'clip' ? 'cut as clip' : name)).join(', ')
  const all = `import { type Box, type Item, ${taken} } from './duo-all.ts'\n`
  const answers = "import { error, notFound } from 'fyrqo/server'\n"
  const isOwn = (_: Case, i: number): boolean => i % 2 === 0
  const away = cases.filter((one, i) => !isOwn(one, i))
  const others = away.map(({ name }) => `${name} as other_${name}`).join(', ')
  const own = cases.map((one, i) =>
    isOwn(one, i) ? one.code : one.passes.replace('other.', 'other_'),
  )
  return {
    source: `${answers}${all}import { ${others} } from './duo-all.ts'\nexport ${limit}${own.join('\n')}\n`,
    more: {
      'duo-shared.ts': `import { LIMIT } from './app.ts'\n${exported(shared)}`,
      'duo-part.ts': `${answers}${all}import { LIMIT } from './app.ts'\n${away.map(({ code }) => code).join('\n')}\n`,
      'duo-all.ts':
        "export * from './duo-shared.ts'\nexport { clip as cut } from './duo-shared.ts'\nexport * from './duo-part.ts'\n",
    },
  }
}
