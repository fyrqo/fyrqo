/**
 * The types that adapters write (Cloudflare: `Env` and `Platform.env`), for `fyrqo sync`, `fyrqo dev` and `fyrqo
 * build` alike: each named app has an adapter and a work folder of its own, so each gets its own.
 */
import type { ResolvedConfig } from './config.ts'

/** Writes them for each of `apps`. What stops one app goes to `failed`, and the others get theirs. */
export async function writeAdapterTypes(
  apps: readonly Pick<ResolvedConfig, 'root' | 'srcDir' | 'workDir' | 'adapter'>[],
  log: (message: string) => void,
  failed: (message: string) => void,
): Promise<void> {
  // One after the other: a tool of the host runs for each (`wrangler types`).
  for (const { root, srcDir, workDir, adapter } of apps)
    try {
      await adapter?.types?.({ root, srcDir, workDir, log })
    } catch (e) {
      failed(e instanceof Error ? e.message : String(e))
    }
}
