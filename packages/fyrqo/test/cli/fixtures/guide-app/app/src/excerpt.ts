/**
 * The names around an excerpt of the guide: `ctx` of a handler, the state of a component, a function of the app. Each
 * has one meaning on every page.
 */
import { signal } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { defineStore, useStore } from 'fyrqo/store'
import hero from './images/hero.jpg'
import { type Item, cartStore } from './stores/cart.ts'

/** Inside a loader, an action, an endpoint or a hook. */
export let ctx: RequestContext
export let slug: string
export let html: string

/** Inside a handler or a component: what the address names. */
export let id: string

/** Inside a component. */
export interface Todo {
  id: number
  title: string
  done: boolean
}
export const count = signal(0)
export const todos = signal<Todo[]>([{ id: 1, title: 'Write', done: false }])
export let todo: Todo
export const user = signal<{ id: string; name: string } | undefined>(undefined)
export const cart = useStore(cartStore)
export let item: Item
export let post: { slug: string; title: string }
export const order = signal(Promise.resolve({ id: 1, total: 29 }))
export let rest: { id?: string; class?: string }
export const open = (): void => {}
export const save = async (): Promise<void> => {}
export const drawer: { close(): void; onclose?: () => void } = { close() {} }

export const avatar = hero
export const photo = hero

/** A store's setup function. */
export const setup = () => ({ items: signal<Item[]>([]), draft: signal('') })
export const settingsStore = defineStore('settings', () => ({ email: signal('') }))
