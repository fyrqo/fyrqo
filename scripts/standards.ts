/**
 * The standards Fyrqo targets, pinned in one place, and a check for newer published versions.
 *
 *   bun scripts/standards.ts           # print the table
 *   bun scripts/standards.ts --latest  # also ask each publisher; exits 1 if one is newer
 *
 * The monthly `standards` CI job runs `--latest`, so the framework never stays behind.
 * Where a version also appears in code (OpenAPI), the tests check it matches this table.
 */

export interface Standard {
  name: string
  version: string
  url: string
  /** Fetches the newest published version, or `undefined` when it can't be determined. */
  latest?: () => Promise<string | undefined>
}

const text = async (url: string): Promise<string> => {
  const r = await fetch(url, {
    headers: { 'user-agent': 'fyrqo-standards-check', accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  return r.text()
}

/** The highest `x.y.z` tag of a GitHub repository (ignoring pre-releases). */
const githubTag =
  (repo: string, prefix = '') =>
  async (): Promise<string | undefined> => {
    const tags = JSON.parse(
      await text(`https://api.github.com/repos/${repo}/tags?per_page=100`),
    ) as {
      name: string
    }[]
    const versions = tags
      .map((t) => t.name.replace(prefix, '').replace(/^v/, ''))
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
    return versions.sort(compareVersions).at(-1)
  }

/** The highest number matching `pattern` (first group) on a page. */
const onPage = (url: string, pattern: RegExp) => async (): Promise<string | undefined> => {
  const found = [...(await text(url)).matchAll(pattern)].map((m) => m[1] as string)
  return found.sort(compareVersions).at(-1)
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(Number)
  const pb = b.split(/[.-]/).map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

export const STANDARDS: Standard[] = [
  {
    name: 'WinterTC Minimum Common Web API (Ecma-429)',
    version: '1',
    url: 'https://ecma-international.org/publications-and-standards/standards/ecma-429/',
    latest: onPage(
      'https://ecma-international.org/publications-and-standards/standards/ecma-429/',
      /(\d+)(?:st|nd|rd|th) edition/gi,
    ),
  },
  {
    name: 'OpenAPI',
    version: '3.2.1',
    url: 'https://spec.openapis.org/oas/latest.html',
    latest: githubTag('OAI/OpenAPI-Specification'),
  },
  {
    name: 'JSON Schema',
    version: '2020-12',
    url: 'https://json-schema.org/specification',
    latest: onPage('https://json-schema.org/specification', /draft\/(\d{4}-\d{2})\//g),
  },
  {
    name: 'AsyncAPI (channel docs, planned)',
    version: '3.1.0',
    url: 'https://www.asyncapi.com/docs/reference/specification/latest',
    latest: githubTag('asyncapi/spec'),
  },
  {
    name: 'Problem Details (RFC 9457)',
    version: '9457',
    url: 'https://www.rfc-editor.org/rfc/rfc9457',
  },
  {
    name: 'HTTP semantics (RFC 9110)',
    version: '9110',
    url: 'https://www.rfc-editor.org/rfc/rfc9110',
  },
  {
    name: 'HTTP caching (RFC 9111)',
    version: '9111',
    url: 'https://www.rfc-editor.org/rfc/rfc9111',
  },
  { name: 'WebSocket (RFC 6455)', version: '6455', url: 'https://www.rfc-editor.org/rfc/rfc6455' },
  {
    name: 'Server-Sent Events (WHATWG HTML, living)',
    version: 'living',
    url: 'https://html.spec.whatwg.org/multipage/server-sent-events.html',
  },
  { name: 'Standard Schema', version: '1', url: 'https://standardschema.dev' },
  // The `v1` signature scheme (HMAC-SHA256) of `sign` and `verifyWebhook`; the repository's tags number its libraries.
  { name: 'Standard Webhooks', version: '1', url: 'https://www.standardwebhooks.com' },
  {
    // The document's `specVersion` is major.minor; the repository's tags also number schema fixes (1.7.2).
    name: 'CycloneDX (SBOMs)',
    version: '1.7',
    url: 'https://cyclonedx.org/specification/overview/',
    latest: async () =>
      (await githubTag('CycloneDX/specification')())?.split('.').slice(0, 2).join('.'),
  },
  {
    name: 'Speculation Rules (living)',
    version: 'living',
    url: 'https://wicg.github.io/nav-speculation/',
  },
]

if (import.meta.main) {
  const width = Math.max(...STANDARDS.map((s) => s.name.length))
  for (const s of STANDARDS) console.log(`${s.name.padEnd(width)}  ${s.version}`)
  if (process.argv.includes('--latest')) {
    let behind = 0
    console.log('')
    for (const s of STANDARDS) {
      if (!s.latest) continue
      try {
        const latest = await s.latest()
        if (!latest) console.log(`?  ${s.name}: could not read the latest version (${s.url})`)
        else if (compareVersions(latest, s.version) > 0) {
          behind++
          console.log(`✗  ${s.name}: ${s.version} → ${latest} is published (${s.url})`)
        } else console.log(`✓  ${s.name}: ${s.version} is the latest`)
      } catch (e) {
        console.log(`?  ${s.name}: ${(e as Error).message}`)
      }
    }
    if (behind) process.exit(1)
  }
}
