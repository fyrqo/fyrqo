/**
 * Every default in one namespace: `defaults` from `fyrqo/config`, the config schema, and the build scripts.
 * Build-time only: runtime code imports `defaults.ts` or an area file directly, because a re-export kept Bun from
 * dropping unused constants and grew every client bundle.
 */

export * from './defaults/addresses.ts'
export * from './defaults/assets.ts'
export * from './defaults/beside.ts'
export * from './defaults/css.ts'
export * from './defaults/duoryn.ts'
export * from './defaults/hosts.ts'
export * from './defaults/i18n.ts'
export * from './defaults/jobs.ts'
export * from './defaults/logs.ts'
export * from './defaults/media.ts'
export * from './defaults/navigation.ts'
export * from './defaults/schema.ts'
export * from './defaults/services.ts'
export * from './defaults/sessions.ts'
export * from './defaults/translator.ts'
export * from './defaults.ts'
