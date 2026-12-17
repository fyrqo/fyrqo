/**
 * The API reference pages a build serves (RFC 0031 §7): the app's own document's, and one for each `api.docs.clients`
 * entry (another service's document, from the copy `fyrqo sync` kept), all with a service switcher. With
 * `staticExport`, the same pages are written as files too.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { type ApiDocsDocument, renderApiDocsSet } from '#api-docs'
import type { Builtin } from '#server'
import { readClient } from './clients.ts'
import type { ResolvedConfig } from './config.ts'
import { siblingDocuments } from './service-run.ts'

/** The pages to serve, written to `outDir` too when the docs ask for a static export. */
export async function apiDocsPages(
  config: Pick<
    ResolvedConfig,
    'api' | 'app' | 'clients' | 'root' | 'service' | 'services' | 'workDir'
  >,
  doc: Record<string, unknown>,
  outDir: string,
): Promise<Builtin[]> {
  const docs = config.api.docs
  if (!docs) return []
  const { path, staticOut, clients, ...options } = docs
  const documents: ApiDocsDocument[] = [{ name: '', doc }]
  for (const name of clients) {
    const client = config.clients[name]
    const why = client
      ? await readClient(config.root, client, { offline: true }).then(
          (loaded) => void documents.push({ name, doc: loaded.doc, client: name }),
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        )
      : 'not in `clients`'
    if (why) console.warn(`[fyrqo] api.docs.clients: ${name}: ${why}; its page is left out.`)
  }
  // A service's page has the others' too (RFC 0031 §3), from their last build: one switcher across the services.
  for (const sibling of siblingDocuments(config)) {
    if (documents.some((d) => d.name === sibling.name))
      console.warn(
        `[fyrqo] api.docs: service ${sibling.name} has the name of a client in api.docs.clients; its page is left out.`,
      )
    else documents.push(sibling)
  }
  const trailingSlash = config.app.trailingSlash
  const served = renderApiDocsSet(documents, { ...options, path, trailingSlash })
  if (staticOut) {
    const file = join(outDir, staticOut)
    const pages =
      documents.length > 1
        ? renderApiDocsSet(documents, { ...options, path, trailingSlash }, basename(file))
        : served
    pages.forEach((p, i) => {
      const at = i === 0 ? file : join(dirname(file), documents[i]?.name ?? '', 'index.html')
      mkdirSync(dirname(at), { recursive: true })
      writeFileSync(at, p.html)
    })
  }
  return served.map((p) => ({ path: p.path, type: 'text/html; charset=utf-8', body: p.html }))
}
