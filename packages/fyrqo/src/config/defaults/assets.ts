/**
 * The assets prefix and the prefixes built on it, together: Bun folds and drops them only within one module.
 * Imported directly (`#config/defaults-assets`), not re-exported.
 */

/** URL prefix of the files the build writes: island code, CSS, fonts, images and catalog chunks (`assetsPrefix`). */
export const ASSETS_PREFIX = '/_fyrqo/'
/** Where islands' per-locale catalog chunks are served: the `i18n/` folder of `assetsPrefix` (hashed, so immutable). */
export const I18N_CHUNK_PREFIX = `${ASSETS_PREFIX}i18n/`
/** Where encoded images are served: the `img/` folder of `assetsPrefix`, so they are immutable everywhere. */
export const IMAGE_PREFIX = `${ASSETS_PREFIX}img/`
