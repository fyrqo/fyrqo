import { type HeaderRule, headerRules, scriptHash, securityRule } from '@fyrqo/config/headers'
import { type AppOptions, type ClientManifest, inlineScriptBodies } from '@fyrqo/server'
import type { ResolvedConfig } from './config.ts'

/**
 * `security` and `headers` from the config as the rules every host applies: the security rule first (with the CSP
 * hashes of every inline script this build writes), then the app's rules in order.
 */
export async function resolveHeaderRules(
  config: Pick<ResolvedConfig, 'security' | 'headers' | 'stage'>,
  manifest: ClientManifest,
  options: AppOptions,
  stage = config.stage,
): Promise<Required<HeaderRule>[]> {
  const hashes = await Promise.all(inlineScriptBodies(manifest, options).map(scriptHash))
  return [securityRule(config.security, stage, hashes), ...headerRules(config.headers)]
}
