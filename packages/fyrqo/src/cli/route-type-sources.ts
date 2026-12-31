import type { RouteTypeSources } from './app-types.ts'
import { channelFiles } from './build.ts'
import type { ResolvedConfig } from './config.ts'
import type { findCrates } from './crates.ts'
import { jobFiles } from './jobs-build.ts'
import { rustApiFiles } from './rust-api.ts'

/** What the types of an app's routes are made of besides its route files. */
export const routeTypeSources = (
  config: ResolvedConfig,
  crates: ReturnType<typeof findCrates>,
): RouteTypeSources => ({
  channels: channelFiles(config.channelsDir),
  rust: crates.length > 0,
  endpoints: rustApiFiles(config, crates),
  apiBase: config.api.base,
  jobs: jobFiles(config),
  hooksFile: config.hooksFile,
})
