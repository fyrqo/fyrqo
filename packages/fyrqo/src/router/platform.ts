/**
 * The host's platform object as app code sees it. `Platform` is what the app declares its host passes (`fyrqo sync`
 * writes it from the adapter's bindings), so the object the host handed over is that by declaration: the one place
 * this is asserted, for requests, channels and jobs alike.
 */
import type { Platform } from './types.ts'

/** What the host passed (`env`, `ctx`, …), typed as the app's `Platform`. */
export const hostPlatform = (platform: unknown): Platform => platform as Platform
