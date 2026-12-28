/**
 * Forms (RFC 0048): one app built as a site, a desktop app, an extension. Reading the config turns each form into a
 * named app, `<app>-<form>`, so every command, output folder and host works on it as on any other. This module is the
 * only place that knows both sides.
 */
import type { Plugin } from '#server'
import type { FyrqoConfig } from './config.ts'
import { overlay } from './service-options.ts'
import type { FormConfig, ServiceConfig } from './service-types.ts'

/** The form that a named app was made of. */
export interface AppForm {
  /** Its name in `forms`: `import.meta.env.FORM`. */
  name: string
  /** The app in `services` that lists it. Without one, `forms` is at the root of the config. */
  app?: string
  /** The form's own plugins. Those of the app stay the app's: each list is read where it is written. */
  plugins: readonly Plugin[]
}

// The entry that `expandForms` made is the key: the config keeps its shape, and nobody can write such an entry.
const forms = new WeakMap<ServiceConfig, AppForm>()

export const formOf = (entry: ServiceConfig | undefined): AppForm | undefined =>
  entry && forms.get(entry)

/** What can be written in two places: a form's value replaces the app's, in whichever of them each is. */
const TWICE = [
  ['port', 'server', 'port'],
  ['host', 'server', 'host'],
  ['tls', 'server', 'tls'],
  ['runtime', 'backend', 'runtime'],
  ['system', 'backend', 'system'],
] as const

/** The app's options without those that the form writes in the other place. */
function without(app: ServiceConfig, form: FormConfig): ServiceConfig {
  const rest: ServiceConfig = { ...app, server: { ...app.server }, backend: { ...app.backend } }
  for (const [short, group, key] of TWICE) {
    if (form[short] !== undefined && rest[group]) Reflect.deleteProperty(rest[group], key)
    const long = form[group]
    if (long && Object.hasOwn(long, key)) delete rest[short]
  }
  // The lists are merged one by one, so the app's move to where the form has its own.
  if (form.backend?.routes && app.routes) {
    rest.backend = { ...rest.backend, routes: app.routes }
    delete rest.routes
  } else if (form.routes && app.backend?.routes) {
    rest.routes = app.backend.routes
    delete rest.backend?.routes
  }
  for (const group of ['server', 'backend'] as const)
    if (!Object.keys(rest[group] ?? {}).length) delete rest[group]
  return rest
}

function entryOf(app: ServiceConfig, form: FormConfig, made: AppForm): ServiceConfig {
  const { forms: _forms, plugins, excludePlugins = [], ...own } = app
  const entry = overlay(without(own, form), form)
  if (plugins) entry.plugins = plugins
  const excluded = [...excludePlugins, ...(form.excludePlugins ?? [])]
  if (excluded.length) entry.excludePlugins = [...new Set(excluded)]
  forms.set(entry, made)
  return entry
}

/** The config with each form as a named app, in the place of the app that lists it. */
export function expandForms(config: FyrqoConfig): FyrqoConfig {
  const { forms: own, services = {} } = config
  if (own && Object.keys(services).length)
    throw new Error(
      '[fyrqo] `forms` next to `services` belongs to no app: write it in the app that has these forms.',
    )
  const out: Record<string, ServiceConfig> = {}
  const add = (name: string, entry: ServiceConfig, from: string): void => {
    if (Object.hasOwn(out, name))
      throw new Error(`[fyrqo] ${from} makes an app called "${name}", and there is one already.`)
    out[name] = entry
  }
  for (const [name, form] of Object.entries(own ?? {}))
    add(name, entryOf({}, form, { name, plugins: form.plugins ?? [] }), `forms.${name}`)
  for (const [app, entry] of Object.entries(services)) {
    if (!entry.forms) {
      add(app, entry, `services.${app}`)
      continue
    }
    const listed = Object.entries(entry.forms)
    if (!listed.length) throw new Error(`[fyrqo] services.${app}.forms has no form.`)
    for (const [name, form] of listed) {
      const made = { name, app, plugins: form.plugins ?? [] }
      add(`${app}-${name}`, entryOf(entry, form, made), `services.${app}.forms.${name}`)
    }
  }
  const { forms: _forms, ...rest } = config
  return own || config.services ? { ...rest, services: out } : rest
}

type Services = NonNullable<FyrqoConfig['services']>

/** The named apps that `name` stands for: itself, or the forms of the app of that name. */
export const namedBy = (services: Services, name: string): string[] =>
  Object.hasOwn(services, name)
    ? [name]
    : Object.keys(services).filter((key) => formOf(services[key])?.app === name)

/** The named apps a command was given, an app with forms as all of them. Stops at a name that there is not. */
export function appNames(services: Services, given: readonly string[]): string[] {
  const names = given.flatMap((name) => {
    const found = namedBy(services, name)
    if (!found.length) throw noService(services, name)
    return found
  })
  return [...new Set(names)]
}

/** What to say of a name that is no app: the ones there are, or the forms of the app it names. */
export function noService(services: Services | undefined, name: string): Error {
  const all = Object.keys(services ?? {})
  const own = namedBy(services ?? {}, name)
  if (own.length)
    return new Error(`[fyrqo] "${name}" has several forms: name one of ${own.join(', ')}.`)
  return new Error(
    `[fyrqo] No service "${name}": the config has ${all.join(', ') || 'no `services`'}.`,
  )
}

/**
 * The values `import.meta.env.FORM` can have in the code of a named app: the forms of its app, since they share their
 * code. In a whole project those of all its apps, and `undefined` with one that has no forms.
 */
export function formNames({
  service,
  services,
}: {
  service?: { form?: AppForm }
  services: Services
}): (string | undefined)[] {
  const all = Object.values(services).map(formOf)
  const own = service ? all.filter((form) => form?.app === service.form?.app) : all
  return [...new Set((service && !service.form ? [undefined] : own).map((form) => form?.name))]
}

/** The name under which the config itself has the options of a named app. `undefined`: they are at its root. */
export const writtenName = (
  service: { name: string; form?: AppForm } | undefined,
): string | undefined => (service?.form ? service.form.app : service?.name)

/** The keys that lead to lists of plugins in the config, in the order of an app's lists. `undefined`: it has none there. */
export type PluginPaths = readonly (readonly string[] | undefined)[]

/** Where the config lists the plugins of a named app: the app's own, and those of its form. */
export function pluginPaths(service: { name: string; form?: AppForm }): PluginPaths {
  const { name, form } = service
  const app = form ? form.app : name
  const at = app === undefined ? [] : ['services', app]
  return [
    app === undefined ? undefined : [...at, 'plugins'],
    form ? [...at, 'forms', form.name, 'plugins'] : undefined,
  ]
}
