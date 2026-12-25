import { ENV_BUN } from '#config/defaults-beside'

/**
 * What a compiled program that a command starts gets: the Bun that runs the command, for its JavaScript. An app with none
 * doesn't look at it.
 */
export const ownBun = (): Record<string, string> => ({
  [ENV_BUN]: process.env[ENV_BUN] || process.execPath,
})
