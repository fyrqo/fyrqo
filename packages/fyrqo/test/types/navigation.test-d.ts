// Type tests of `fyrqo/navigation` (RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type { ReadonlySignal } from 'fyrqo'
import {
  afterNavigate,
  beforeNavigate,
  closeLayers,
  dropPrefetched,
  type Guard,
  type HrefArgs,
  type HrefOptions,
  historyLayer,
  href,
  type NavigateOptions,
  type Navigation,
  type NavigationState,
  navigate,
  navigation,
  refresh,
  shared,
  useNavigation,
} from 'fyrqo/navigation'
import type * as router from 'fyrqo/router'

// href and its argument types are the router's.
expectTypeOf(href).toEqualTypeOf<typeof router.href>()
expectTypeOf<HrefArgs<'/x'>>().toEqualTypeOf<router.HrefArgs<'/x'>>()
expectTypeOf<HrefOptions>().toEqualTypeOf<router.HrefOptions>()

// The reactive navigation state: read-only signals.
expectTypeOf<NavigationState>().toEqualTypeOf<'idle' | 'loading' | 'submitting'>()
expectTypeOf(navigation.state).toEqualTypeOf<ReadonlySignal<NavigationState>>()
expectTypeOf(navigation.to).toEqualTypeOf<ReadonlySignal<URL | null>>()
expectTypeOf(navigation.progress).toEqualTypeOf<ReadonlySignal<number>>()
expectTypeOf(useNavigation()).toEqualTypeOf<typeof navigation>()
// @ts-expect-error the state is read-only
navigation.state.value = 'idle'
// The router's shared instance (internal, but reachable from this entry): the same state, writable.
expectTypeOf(shared.state.value).toEqualTypeOf<NavigationState>()
expectTypeOf(shared.layers).toExtend<{ onBack: () => void }[]>()

// Navigating: options, guards and listeners.
expectTypeOf(navigate).toEqualTypeOf<(href: string, options?: NavigateOptions) => Promise<void>>()
expectTypeOf<NavigateOptions>().toEqualTypeOf<{ replace?: boolean; keepScroll?: boolean }>()
// @ts-expect-error an unknown option is a typo
navigate('/', { scroll: false })
expectTypeOf(refresh).toEqualTypeOf<() => Promise<void>>()
expectTypeOf(dropPrefetched).toEqualTypeOf<() => void>()
expectTypeOf<Navigation>().toEqualTypeOf<{
  from: URL
  to: URL
  type: 'link' | 'form' | 'pop' | 'code'
  cancel: () => void
}>()
expectTypeOf<Guard>().toEqualTypeOf<(nav: Navigation) => unknown>()
expectTypeOf(beforeNavigate).toEqualTypeOf<(guard: Guard) => () => void>()
expectTypeOf(afterNavigate).toEqualTypeOf<(fn: (nav: Navigation) => void) => () => void>()

// History layers: a dialog the back button closes.
expectTypeOf(historyLayer).toEqualTypeOf<(onBack: () => void) => () => void>()
expectTypeOf(closeLayers).toEqualTypeOf<(state: unknown) => boolean>()
