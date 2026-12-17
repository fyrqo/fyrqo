import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type NativeRenderJob, renderNative } from './index.ts'

export interface RenderReport {
  /** Only a detailed report needs the contents of an HTML file rendered by the native binary. */
  detail: boolean
  rendered: Rendered
}

export type Rendered = (
  path: string,
  page: boolean,
  body: string | Uint8Array | number,
  seed?: boolean,
  pattern?: string,
) => void

/** Report only the files the native renderer actually wrote, once the batch succeeds. */
export async function renderNativeFiles(
  binary: string,
  outDir: string,
  out: string,
  jobs: readonly (NativeRenderJob & { pattern?: string })[],
  report?: RenderReport,
): Promise<void> {
  await renderNative(binary, outDir, out, jobs)
  if (report)
    for (const job of jobs) {
      const file = join(out, job.file)
      report.rendered(
        job.anyStatus ? '404.html' : job.path,
        job.page,
        job.page && report.detail ? readFileSync(file) : statSync(file).size,
        false,
        job.pattern,
      )
    }
}
