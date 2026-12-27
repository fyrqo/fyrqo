/**
 * The Duoryn compiler the tests run with: its portable edition, pinned here with its checksum.
 *
 *   bun scripts/duoryn-compiler.ts           # fetch the pinned one, print its path
 *   bun scripts/duoryn-compiler.ts --latest  # the newest release, checked against its own SHA256SUMS
 *
 * CI puts the path into `FYRQO_DUORYN`. The daily `duoryn` workflow takes `--latest`, so a release that breaks the
 * `duo:` imports is seen before anybody updates the pin. Only the tests use this: Fyrqo itself downloads no compiler.
 */
import { existsSync } from 'node:fs'
import { mkdir, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { answerOf } from './registries.ts'

export const DUORYN = {
  version: '0.11.1',
  sha256: '92e203385b7505092ba5c0e1fa65179a49517d10e93f0d6ac8d3513d944aaa28',
}

const RELEASES = 'duoryn/duoryn/releases'
const fileOf = (version: string): string => `duoryn-${version}-portable.mjs`
const download = (version: string, file: string): string =>
  `https://github.com/${RELEASES}/download/v${version}/${file}`

/** The checksum a `SHA256SUMS` text gives for `file`. */
export function sumOf(sums: string, file: string): string {
  for (const line of sums.split('\n')) {
    const [sum, name] = line.trim().split(/\s+\*?/)
    if (name === file && sum !== undefined && /^[0-9a-f]{64}$/.test(sum)) return sum
  }
  throw new Error(`SHA256SUMS has no checksum of ${file}`)
}

/** The version of the newest release in GitHub's list, which has the newest first. Duoryn's are pre-releases so far. */
export function newestOf(releases: unknown): string {
  for (const release of Array.isArray(releases) ? releases : []) {
    const version = /^v(\d+\.\d+\.\d+)$/.exec(String(release?.tag_name))?.[1]
    if (version !== undefined && release?.draft !== true) return version
  }
  throw new Error('GitHub lists no release of Duoryn')
}

async function get<T>(url: string, read: (answer: Response) => Promise<T>): Promise<T> {
  const token = process.env.GITHUB_TOKEN
  // The API alone needs it, for its rate limit.
  const api = token && url.startsWith('https://api.github.com/')
  const headers = {
    'user-agent': 'fyrqo-duoryn-check',
    ...(api ? { authorization: `Bearer ${token}` } : {}),
  }
  const answer = await answerOf(url, headers, read, 60_000)
  if (answer === undefined) throw new Error(`${url} is not there`)
  return answer
}

/** The release to take: the pinned one, or the newest. */
async function wanted(latest: boolean): Promise<typeof DUORYN> {
  if (!latest) return DUORYN
  const list = await get(`https://api.github.com/repos/${RELEASES}?per_page=10`, (r) => r.json())
  const version = newestOf(list)
  const sums = await get(download(version, 'SHA256SUMS'), (r) => r.text())
  return { version, sha256: sumOf(sums, fileOf(version)) }
}

/** Fetches a compiler unless it is there, and gives its path. A file with another checksum is never used. */
async function compiler({ version, sha256 }: typeof DUORYN): Promise<string> {
  const dir = join(homedir(), '.cache/fyrqo/duoryn', version)
  const file = join(dir, fileOf(version))
  const matches = (bytes: ArrayBuffer): boolean =>
    new Bun.CryptoHasher('sha256').update(bytes).digest('hex') === sha256
  if (existsSync(file) && matches(await Bun.file(file).arrayBuffer())) return file
  const bytes = await get(download(version, fileOf(version)), (r) => r.arrayBuffer())
  if (!matches(bytes)) throw new Error(`${fileOf(version)} has another checksum than ${sha256}`)
  await mkdir(dir, { recursive: true })
  await Bun.write(`${file}.${process.pid}`, bytes)
  await rename(`${file}.${process.pid}`, file)
  return file
}

if (import.meta.main) {
  const release = await wanted(process.argv.includes('--latest'))
  if (release.version !== DUORYN.version) {
    console.error(`Duoryn ${release.version} is out, the tests are pinned to ${DUORYN.version}`)
  }
  console.log(await compiler(release))
}
