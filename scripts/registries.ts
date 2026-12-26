/**
 * What is out already: a version on npm, a crate on crates.io, a GitHub release. The release scripts ask here, so
 * that a run does only what is missing and can be repeated. Like every script a job of the Release workflow runs
 * without installed packages (`bun --no-install`), it imports files of this repository and Node's modules only.
 */
import { record, records } from '../packages/fyrqo/src/config/guards.ts'

/** Attempts at a question a server fails to answer, each after a longer pause (milliseconds, times the attempts made). */
const ATTEMPTS = 4
const PAUSE = 500
const TIMEOUT = 30_000

const REPOSITORY = process.env.GITHUB_REPOSITORY ?? 'fyrqo/fyrqo'
/** This repository in GitHub's REST API. */
const GITHUB = `${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${REPOSITORY}`

/**
 * What `read` takes from an answer; `undefined` for a 404. Asked again when the server fails, cannot be reached or
 * breaks off.
 */
export async function answerOf<T>(
  url: string,
  headers: Record<string, string>,
  read: (answer: Response) => Promise<T>,
  timeout = TIMEOUT,
): Promise<T | undefined> {
  let problem = ''
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    await Bun.sleep(attempt * PAUSE)
    try {
      const answer = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) })
      if (answer.ok) return await read(answer)
      if (answer.status === 404) return undefined
      problem = `status ${answer.status}`
      if (answer.status < 500 && answer.status !== 429) break
    } catch (error) {
      problem = String(error)
    }
  }
  throw new Error(`${url}: ${problem}`)
}

/** A JSON answer; `undefined` for a 404. */
const ask = (url: string, headers: Record<string, string> = {}): Promise<unknown> =>
  answerOf(url, { accept: 'application/json', ...headers }, (answer) => answer.json())

/** The headers of a request to GitHub. */
const github = (): Record<string, string> => ({
  accept: 'application/vnd.github+json',
  ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
})

/** GET of a path of this repository's REST API, `/releases/latest`; `undefined` for a 404. */
export const fromGitHub = (path: string): Promise<unknown> => ask(`${GITHUB}${path}`, github())

/** POST or PATCH to a path of this repository's REST API. Not repeated: GitHub may have done it before it failed. */
export async function toGitHub(method: 'POST' | 'PATCH', path: string, body: unknown) {
  const res = await fetch(`${GITHUB}${path}`, {
    method,
    headers: { ...github(), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: status ${res.status} ${text}`)
  const answer: unknown = text ? JSON.parse(text) : undefined
  return answer
}

const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** The integrity npm has for a version (`sha512-…`), `undefined` when the version is not on npm. */
export async function npmIntegrity(name: string, version: string): Promise<string | undefined> {
  const url = `https://registry.npmjs.org/${name.replaceAll('/', '%2f')}/${version}`
  return text(record(record(await ask(url))?.dist)?.integrity)
}

/** The SHA-256 crates.io has for a version (hex), `undefined` when the version is not on crates.io. */
export async function crateChecksum(name: string, version: string): Promise<string | undefined> {
  // crates.io refuses a client that does not say who it is.
  const agent = { 'user-agent': `fyrqo-release (github.com/${REPOSITORY})` }
  const answer = await ask(`https://crates.io/api/v1/crates/${name}/${version}`, agent)
  return text(record(record(answer)?.version)?.checksum)
}

/** The names of the files of a published GitHub release, `undefined` when there is none for the tag. */
export async function releaseAssets(tag: string): Promise<string[] | undefined> {
  const release = record(await fromGitHub(`/releases/tags/${encodeURIComponent(tag)}`))
  return release && records(release.assets).flatMap((a) => text(a.name) ?? [])
}
