// Stylesheets (`css`)
/** `css.split`: one app sheet (`false`), one per route plus shared (`true`), or reusable layout sheets. */
export const CSS_SPLIT = false
/**
 * `css.shared`: with `css.split`, a CSS file used by more than this fraction of the routes goes into the shared sheet
 * (cached once) rather than into each route's. `1`: only `app.css` and the root layout's and boundaries' CSS are
 * shared; `0`: every file is.
 */
export const CSS_SHARED = 0.5
/** In layout mode even a popular layout stays with its routes unless the app sets `css.shared`. */
export const CSS_LAYOUT_SHARED = 1
/** `css.warnConflicts`: with `css.split`, warn when two files style the same selector in another order than before. */
export const CSS_WARN_CONFLICTS = true
/** `css.missing`: with `css.split`, say which prerendered pages use classes whose rules only other routes load. */
export const CSS_MISSING = 'warn'
/**
 * `css.transpile`: CSS is served as written (Baseline Widely available browsers read it), not lowered by Bun's
 * bundler for Chrome 80 and Safari 14.
 */
export const CSS_TRANSPILE = false
/** `css.minify`: production stylesheets lose comments and spare whitespace (the dev server never minifies). */
export const CSS_MINIFY = true
/** Emit no local font overrides until the app supplies measured metrics. */
export const CSS_FONT_FALLBACKS = false
