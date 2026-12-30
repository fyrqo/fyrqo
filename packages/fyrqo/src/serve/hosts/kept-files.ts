import { readdirSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { FILES_TOUCHED_EVERY } from '#config/defaults-hosts'

/**
 * Keeps what is in `folder` as new as it is in use: most Linux systems delete files in `/tmp` that nobody has touched for
 * some days, and a server reads some of its own only when it starts again. It gives what ends that.
 */
export function keepFiles(folder: string, every = FILES_TOUCHED_EVERY): () => void {
  const touch = (): void => {
    const now = new Date()
    for (const name of ['.', ...namesIn(folder)])
      try {
        utimesSync(join(folder, name), now, now)
      } catch {
        // It is gone, or it was replaced just now.
      }
  }
  const timer = setInterval(touch, every)
  timer.unref()
  return () => clearInterval(timer)
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}
