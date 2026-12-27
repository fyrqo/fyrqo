/**
 * `packages/fyrqo/README.md` is what the npm page of `fyrqo` shows. It is the repository's README, without the
 * part about the checkout itself, and with every relative link made absolute: npm resolves none of them.
 *
 *   bun scripts/gen-readme.ts           writes it
 *   bun scripts/gen-readme.ts --check   fails when it differs (CI)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const REPO = 'https://github.com/fyrqo/fyrqo'
const RAW = 'https://raw.githubusercontent.com/fyrqo/fyrqo/main'
const TARGET = join(ROOT, 'packages', 'fyrqo', 'README.md')

/** A link as npm can follow it: a file of the repository on GitHub, a picture from its raw content. */
const absolute = (target: string, image: boolean): string =>
  /^(https?:|mailto:|#)/.test(target) ? target : `${image ? RAW : `${REPO}/blob/main`}/${target}`

/** The package's README, from the repository's. */
export function packageReadme(readme: string): string {
  // "Repository" lists the checkout's folders and the contributor's commands: of no use to who installs the package.
  const start = readme.indexOf('\n## Repository\n')
  const end = readme.indexOf('\n## License\n')
  if (start < 0 || end < start)
    throw new Error('README.md: expected a "## Repository" section followed by "## License"')
  const contributing = `
## Contributing

The source, the issues and the contributor's guide are at [github.com/fyrqo/fyrqo](${REPO}): read [CONTRIBUTING.md](${REPO}/blob/main/CONTRIBUTING.md) before opening a pull request.
`
  const body = readme.slice(0, start) + contributing + readme.slice(end)
  // The note comes last: npm and others take the start of the file for the package's summary.
  return `${body
    .replace(
      /(!?)\[((?:[^\]\\]|\\.)*)\]\(([^)\s]+)\)/g,
      (_, bang: string, text: string, target: string) =>
        `${bang}[${text}](${absolute(target, bang === '!')})`,
    )
    .replace(
      /\b(src|href)="([^"]+)"/g,
      (_, attr: string, target: string) => `${attr}="${absolute(target, attr === 'src')}"`,
    )}
<!-- Generated from the repository's README.md by scripts/gen-readme.ts: edit that file, then \`bun run gen\`. -->\n`
}

if (import.meta.main) {
  const next = packageReadme(readFileSync(join(ROOT, 'README.md'), 'utf8'))
  if (process.argv.includes('--check')) {
    if (readFileSync(TARGET, 'utf8') !== next) {
      console.error('packages/fyrqo/README.md is not what README.md gives: run `bun run gen`.')
      process.exit(1)
    }
  } else {
    writeFileSync(TARGET, next)
    console.log('Wrote packages/fyrqo/README.md')
  }
}
