/** The build resolves ICU data once for every runtime, including hosts without ICU. */
import { I18N_RTL } from '#config/defaults-i18n'
import type { I18nLocale } from '#spec'
import type { ResolvedI18n } from '../config.ts'
import { pluralRule } from './plural.ts'

/** A locale's own name, direction, `og:locale` and plural rule. */
export function localeInfo(code: string, meta: ResolvedI18n['metadata'][string] = {}): I18nLocale {
  let name = code
  try {
    const own = new Intl.DisplayNames([code], { type: 'language' }).of(code)
    if (own) name = own.charAt(0).toLocaleUpperCase(code) + own.slice(1)
  } catch {
    // an engine without the name: the code
  }
  const locale = new Intl.Locale(code)

  const max = locale.maximize()
  const script = meta.script ?? max.script
  const rtl = script
    ? /^(Arab|Hebr|Syrc|Thaa|Adlm|Rohg|Nkoo|Samr|Mand|Yezi|Hatr|Sogd|Armi|Mend)$/i.test(script)
    : I18N_RTL.includes(locale.language)
  return {
    code,
    name: meta.name ?? name,
    dir:
      meta.dir ??
      (rtl || (!meta.script && !locale.script && I18N_RTL.includes(code)) ? 'rtl' : 'ltr'),
    og: meta.og ?? `${max.language}_${max.region ?? max.language.toUpperCase()}`,
    ...(script ? { script } : {}),
    ...(meta.hreflang ? { hreflang: meta.hreflang } : {}),
    ...(meta.formatLocale ? { formatLocale: meta.formatLocale } : {}),
    ...(meta.pluralLocale ? { pluralLocale: meta.pluralLocale } : {}),
    plural: pluralRule(meta.pluralLocale ?? code),
  }
}

/** Diagnose missing formatter data and duplicate links before publishing. */
export function localeWarnings(i: ResolvedI18n): string[] {
  const seen = new Map<string, string>()
  const warnings: string[] = []
  for (const code of i.locales) {
    const l = localeInfo(code, i.metadata[code])
    const fmt = l.formatLocale ?? code,
      plural = l.pluralLocale ?? code
    if (
      !Intl.NumberFormat.supportedLocalesOf(fmt).length ||
      !Intl.DateTimeFormat.supportedLocalesOf(fmt).length
    )
      warnings.push(
        `${code} has no number or date data for ${fmt} on this build host. Set metadata.${code}.formatLocale.`,
      )
    if (!Intl.PluralRules.supportedLocalesOf(plural).length)
      warnings.push(
        `${code} has no plural data for ${plural} on this build host. Set metadata.${code}.pluralLocale.`,
      )
    for (const [key, value] of Object.entries({ og: l.og, hreflang: l.hreflang ?? code })) {
      const id = key + ':' + value.toLowerCase()
      const first = seen.get(id)
      if (first)
        warnings.push(
          `${first} and ${code} share ${key} ${value}. Set metadata.${code}.${key} to distinguish them.`,
        )
      else seen.set(id, code)
    }
  }
  return warnings
}

// Share only the exceptional regions with the edge and Rust. Cache these across dev rebuilds.
const scriptsByLanguage = new Map<string, Record<string, string>>()
function languageScripts(lang: string) {
  const known = scriptsByLanguage.get(lang)
  if (known) return known
  const base = new Intl.Locale(lang).maximize().script
  const scripts: Record<string, string> = {}
  if (base) {
    scripts[lang] = base
    const letters = 'abcdefghijklmnopqrstuvwxyz'
    for (const a of letters)
      for (const b of letters) {
        const tag = `${lang}-${a}${b}`
        const script = new Intl.Locale(tag).maximize().script
        if (script && script !== base) scripts[tag] = script
      }
  }
  scriptsByLanguage.set(lang, scripts)
  return scripts
}

/** Script hints for language ranges shared by the server and a static edge resolver. */
export function scriptHints(i: ResolvedI18n): Record<string, string> {
  const scripts: Record<string, string> = {}
  if (!i.crossScript && i.detect.includes('header')) {
    for (const code of i.locales) {
      const lang = code.toLowerCase().split('-')[0]
      if (lang && lang.length <= 3) Object.assign(scripts, languageScripts(lang))
    }
    for (const code of i.locales) {
      const script = i.metadata[code]?.script
      if (script) scripts[code.toLowerCase()] = script
    }
  }
  return scripts
}
