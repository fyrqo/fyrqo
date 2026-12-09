/**
 * JSX type definitions. Fyrqo compiles JSX away at build time, so there is no runtime
 * `jsx()` function: these types only drive editor checking and completion.
 */

type Booleanish = boolean | 'true' | 'false'
type Value<T> = T | (() => T) | { readonly value: T }

export type EventHandler<E extends Event, T extends EventTarget = HTMLElement> = (
  event: E & { currentTarget: T },
) => void

interface EventAttributes {
  onClick?: EventHandler<MouseEvent>
  onDblClick?: EventHandler<MouseEvent>
  onContextMenu?: EventHandler<MouseEvent>
  onMouseDown?: EventHandler<MouseEvent>
  onMouseUp?: EventHandler<MouseEvent>
  onMouseEnter?: EventHandler<MouseEvent>
  onMouseLeave?: EventHandler<MouseEvent>
  onMouseMove?: EventHandler<MouseEvent>
  onMouseOver?: EventHandler<MouseEvent>
  onMouseOut?: EventHandler<MouseEvent>
  onPointerDown?: EventHandler<PointerEvent>
  onPointerUp?: EventHandler<PointerEvent>
  onPointerMove?: EventHandler<PointerEvent>
  onPointerEnter?: EventHandler<PointerEvent>
  onPointerLeave?: EventHandler<PointerEvent>
  onTouchStart?: EventHandler<TouchEvent>
  onTouchEnd?: EventHandler<TouchEvent>
  onTouchMove?: EventHandler<TouchEvent>
  onKeyDown?: EventHandler<KeyboardEvent>
  onKeyUp?: EventHandler<KeyboardEvent>
  onFocus?: EventHandler<FocusEvent>
  onBlur?: EventHandler<FocusEvent>
  onFocusIn?: EventHandler<FocusEvent>
  onFocusOut?: EventHandler<FocusEvent>
  onInput?: EventHandler<InputEvent>
  onChange?: EventHandler<Event>
  onSubmit?: EventHandler<SubmitEvent>
  onReset?: EventHandler<Event>
  onScroll?: EventHandler<Event>
  onWheel?: EventHandler<WheelEvent>
  onLoad?: EventHandler<Event>
  onError?: EventHandler<Event>
  onToggle?: EventHandler<Event>
  onAnimationEnd?: EventHandler<AnimationEvent>
  onTransitionEnd?: EventHandler<TransitionEvent>
}

export type ClassValue =
  | string
  | Record<string, unknown>
  | (string | false | null | undefined)[]
  | undefined

export interface HTMLAttributes extends EventAttributes {
  children?: JSX.Element
  ref?: (el: HTMLElement) => void
  /** A string, `{ name: condition }` or a list (falsy entries are skipped). */
  class?: Value<ClassValue>
  className?: Value<ClassValue>
  id?: Value<string | undefined>
  style?: Value<string | Record<string, string | number | undefined> | undefined>
  title?: Value<string | undefined>
  lang?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  hidden?: Value<boolean | undefined>
  tabIndex?: Value<number | undefined>
  tabindex?: Value<number | string | undefined>
  role?: string
  slot?: string
  draggable?: Booleanish
  contentEditable?: Booleanish | 'plaintext-only'
  inert?: boolean
  popover?: 'auto' | 'manual' | 'hint' | ''
  popovertarget?: string
  popovertargetaction?: 'show' | 'hide' | 'toggle'

  // Forms, media, links: the commonly used subset across elements.
  href?: Value<string | undefined>
  target?: string
  rel?: string
  download?: string | boolean
  src?: Value<string | undefined>
  srcset?: string
  sizes?: string
  alt?: string
  width?: number | string
  height?: number | string
  loading?: 'eager' | 'lazy'
  decoding?: 'sync' | 'async' | 'auto'
  fetchpriority?: 'high' | 'low' | 'auto'
  type?: string
  name?: string
  value?: Value<string | number | readonly string[] | undefined>
  checked?: Value<boolean | undefined>
  selected?: Value<boolean | undefined>
  disabled?: Value<boolean | undefined>
  readonly?: boolean
  required?: boolean
  placeholder?: Value<string | undefined>
  autocomplete?: string
  autofocus?: boolean
  min?: number | string
  max?: number | string
  step?: number | string
  minlength?: number
  maxlength?: number
  pattern?: string
  multiple?: boolean
  for?: string
  htmlFor?: string
  form?: string
  action?: string
  method?: 'get' | 'post' | 'dialog' | 'GET' | 'POST'
  enctype?: string
  open?: Value<boolean | undefined>
  datetime?: string
  content?: string
  charset?: string
  'http-equiv'?: string
  media?: string
  as?: string
  crossorigin?: 'anonymous' | 'use-credentials' | ''
  integrity?: string
  colspan?: number
  rowspan?: number
  controls?: boolean
  autoplay?: boolean
  muted?: boolean
  loop?: boolean
  playsinline?: boolean
  poster?: string
  innerHTML?: string
  textContent?: Value<string | number | undefined>

  [attr: `data-${string}`]: unknown
  [attr: `aria-${string}`]: unknown
  [attr: `client:${string}`]: unknown
}

export interface SVGAttributes extends HTMLAttributes {
  viewBox?: string
  xmlns?: string
  fill?: string
  stroke?: string
  'stroke-width'?: number | string
  'stroke-linecap'?: string
  'stroke-linejoin'?: string
  d?: string
  cx?: number | string
  cy?: number | string
  r?: number | string
  x?: number | string
  y?: number | string
  x1?: number | string
  y1?: number | string
  x2?: number | string
  y2?: number | string
  points?: string
  transform?: string
  'fill-rule'?: string
  'clip-rule'?: string
  offset?: string
  'stop-color'?: string
  gradientUnits?: string
  gradientTransform?: string
  [attr: string]: unknown
}

/**
 * A custom element (any tag with a dash) takes the HTML attributes plus its own, which Fyrqo
 * cannot know: `<pm-button variant="soft">`. Functions are reactive, as on any element.
 */
export type CustomElementAttributes = HTMLAttributes & { [attribute: string]: unknown }

export declare namespace JSX {
  type Element = Node | string | number | boolean | null | undefined | (() => Element) | Element[]
  interface ElementChildrenAttribute {
    children: unknown
  }
  /** Tags: elements, components, and async components (server-rendered, streamed). */
  // biome-ignore lint/suspicious/noExplicitAny: component props are checked per component
  type ElementType = string | ((props: any) => Element | Promise<Element>)
  interface IntrinsicAttributes {
    [attr: `client:${string}`]: unknown
  }
  type IntrinsicElements = {
    [K in keyof HTMLElementTagNameMap]: HTMLAttributes
  } & {
    [K in Exclude<keyof SVGElementTagNameMap, keyof HTMLElementTagNameMap>]: SVGAttributes
  } & {
    [tag: `${string}-${string}`]: CustomElementAttributes
  }
}

/** A function component. */
export type Component<P = Record<string, never>> = (props: P) => JSX.Element

/** Props for components that accept children. */
export type ParentProps<P = Record<string, never>> = P & { children?: JSX.Element }
