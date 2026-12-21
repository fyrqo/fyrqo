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
  onClick?: EventHandler<MouseEvent> | undefined
  onDblClick?: EventHandler<MouseEvent> | undefined
  onContextMenu?: EventHandler<MouseEvent> | undefined
  onMouseDown?: EventHandler<MouseEvent> | undefined
  onMouseUp?: EventHandler<MouseEvent> | undefined
  onMouseEnter?: EventHandler<MouseEvent> | undefined
  onMouseLeave?: EventHandler<MouseEvent> | undefined
  onMouseMove?: EventHandler<MouseEvent> | undefined
  onMouseOver?: EventHandler<MouseEvent> | undefined
  onMouseOut?: EventHandler<MouseEvent> | undefined
  onPointerDown?: EventHandler<PointerEvent> | undefined
  onPointerUp?: EventHandler<PointerEvent> | undefined
  onPointerMove?: EventHandler<PointerEvent> | undefined
  onPointerEnter?: EventHandler<PointerEvent> | undefined
  onPointerLeave?: EventHandler<PointerEvent> | undefined
  onTouchStart?: EventHandler<TouchEvent> | undefined
  onTouchEnd?: EventHandler<TouchEvent> | undefined
  onTouchMove?: EventHandler<TouchEvent> | undefined
  onKeyDown?: EventHandler<KeyboardEvent> | undefined
  onKeyUp?: EventHandler<KeyboardEvent> | undefined
  onFocus?: EventHandler<FocusEvent> | undefined
  onBlur?: EventHandler<FocusEvent> | undefined
  onFocusIn?: EventHandler<FocusEvent> | undefined
  onFocusOut?: EventHandler<FocusEvent> | undefined
  onInput?: EventHandler<InputEvent> | undefined
  onChange?: EventHandler<Event> | undefined
  onSubmit?: EventHandler<SubmitEvent> | undefined
  onReset?: EventHandler<Event> | undefined
  onScroll?: EventHandler<Event> | undefined
  onWheel?: EventHandler<WheelEvent> | undefined
  onLoad?: EventHandler<Event> | undefined
  onError?: EventHandler<Event> | undefined
  onToggle?: EventHandler<ToggleEvent> | undefined
  onAnimationEnd?: EventHandler<AnimationEvent> | undefined
  onTransitionEnd?: EventHandler<TransitionEvent> | undefined
  onAuxClick?: EventHandler<MouseEvent> | undefined
  onPointerCancel?: EventHandler<PointerEvent> | undefined
  onPointerOver?: EventHandler<PointerEvent> | undefined
  onPointerOut?: EventHandler<PointerEvent> | undefined
  onGotPointerCapture?: EventHandler<PointerEvent> | undefined
  onLostPointerCapture?: EventHandler<PointerEvent> | undefined
  onTouchCancel?: EventHandler<TouchEvent> | undefined
  onBeforeInput?: EventHandler<InputEvent> | undefined
  onInvalid?: EventHandler<Event> | undefined
  onSelect?: EventHandler<Event> | undefined
  onFormData?: EventHandler<FormDataEvent> | undefined
  onCompositionStart?: EventHandler<CompositionEvent> | undefined
  onCompositionUpdate?: EventHandler<CompositionEvent> | undefined
  onCompositionEnd?: EventHandler<CompositionEvent> | undefined
  onCopy?: EventHandler<ClipboardEvent> | undefined
  onCut?: EventHandler<ClipboardEvent> | undefined
  onPaste?: EventHandler<ClipboardEvent> | undefined
  onDrag?: EventHandler<DragEvent> | undefined
  onDragStart?: EventHandler<DragEvent> | undefined
  onDragEnd?: EventHandler<DragEvent> | undefined
  onDragEnter?: EventHandler<DragEvent> | undefined
  onDragLeave?: EventHandler<DragEvent> | undefined
  onDragOver?: EventHandler<DragEvent> | undefined
  onDrop?: EventHandler<DragEvent> | undefined
  onScrollEnd?: EventHandler<Event> | undefined
  /** `<dialog>` and popovers. */
  onBeforeToggle?: EventHandler<ToggleEvent> | undefined
  onCancel?: EventHandler<Event> | undefined
  onClose?: EventHandler<Event> | undefined
  /** Invoker commands (`command` / `commandfor`). */
  onCommand?: EventHandler<Event> | undefined
  /** `hidden="until-found"` content found by find-in-page or a fragment link. */
  onBeforeMatch?: EventHandler<Event> | undefined
  onContentVisibilityAutoStateChange?: EventHandler<Event> | undefined
  onAnimationStart?: EventHandler<AnimationEvent> | undefined
  onAnimationIteration?: EventHandler<AnimationEvent> | undefined
  onAnimationCancel?: EventHandler<AnimationEvent> | undefined
  onTransitionStart?: EventHandler<TransitionEvent> | undefined
  onTransitionRun?: EventHandler<TransitionEvent> | undefined
  onTransitionCancel?: EventHandler<TransitionEvent> | undefined
}

export type ClassValue =
  | string
  | Record<string, unknown>
  | (string | false | null | undefined)[]
  | undefined

export interface HTMLAttributes extends EventAttributes {
  children?: JSX.Element | undefined
  ref?: ((el: HTMLElement) => void) | undefined
  /** A string, `{ name: condition }` or a list (falsy entries are skipped). */
  class?: Value<ClassValue> | undefined
  className?: Value<ClassValue> | undefined
  id?: Value<string | undefined>
  style?: Value<string | Record<string, string | number | undefined> | undefined>
  title?: Value<string | undefined>
  lang?: string | undefined
  dir?: 'ltr' | 'rtl' | 'auto' | undefined
  hidden?: Value<boolean | 'until-found' | undefined>
  tabIndex?: Value<number | undefined>
  tabindex?: Value<number | string | undefined>
  role?: string | undefined
  slot?: string | undefined
  draggable?: Booleanish | undefined
  contentEditable?: Booleanish | 'plaintext-only' | undefined
  inert?: boolean | undefined
  popover?: 'auto' | 'manual' | 'hint' | '' | undefined
  popovertarget?: string | undefined
  popovertargetaction?: 'show' | 'hide' | 'toggle' | undefined
  spellcheck?: Booleanish | undefined
  translate?: 'yes' | 'no' | undefined
  autocapitalize?: 'off' | 'none' | 'on' | 'sentences' | 'words' | 'characters' | undefined
  autocorrect?: 'on' | 'off' | undefined
  enterkeyhint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send' | undefined
  inputmode?:
    | 'none'
    | 'text'
    | 'decimal'
    | 'numeric'
    | 'tel'
    | 'search'
    | 'email'
    | 'url'
    | undefined
  accesskey?: string | undefined
  nonce?: string | undefined
  part?: string | undefined
  exportparts?: string | undefined
  is?: string | undefined
  /** Invoker commands: the element `commandfor` names runs `command` when this button is pressed. */
  command?: string | undefined
  commandfor?: string | undefined

  // Forms, media, links: the commonly used subset across elements.
  href?: Value<string | undefined>
  target?: string | undefined
  rel?: string | undefined
  download?: string | boolean | undefined
  src?: Value<string | undefined>
  srcset?: string | undefined
  sizes?: string | undefined
  alt?: string | undefined
  width?: number | string | undefined
  height?: number | string | undefined
  loading?: 'eager' | 'lazy' | undefined
  decoding?: 'sync' | 'async' | 'auto' | undefined
  fetchpriority?: 'high' | 'low' | 'auto' | undefined
  type?: string | undefined
  name?: string | undefined
  value?: Value<string | number | readonly string[] | undefined>
  checked?: Value<boolean | undefined>
  selected?: Value<boolean | undefined>
  disabled?: Value<boolean | undefined>
  readonly?: boolean | undefined
  required?: boolean | undefined
  placeholder?: Value<string | undefined>
  autocomplete?: string | undefined
  autofocus?: boolean | undefined
  min?: number | string | undefined
  max?: number | string | undefined
  step?: number | string | undefined
  minlength?: number | undefined
  maxlength?: number | undefined
  pattern?: string | undefined
  multiple?: boolean | undefined
  for?: string | undefined
  htmlFor?: string | undefined
  form?: string | undefined
  action?: string | undefined
  method?: 'get' | 'post' | 'dialog' | 'GET' | 'POST' | undefined
  enctype?: string | undefined
  open?: Value<boolean | undefined>
  datetime?: string | undefined
  content?: string | undefined
  charset?: string | undefined
  'http-equiv'?: string | undefined
  media?: string | undefined
  as?: string | undefined
  crossorigin?: 'anonymous' | 'use-credentials' | '' | undefined
  integrity?: string | undefined
  colspan?: number | undefined
  rowspan?: number | undefined
  controls?: boolean | undefined
  autoplay?: boolean | undefined
  muted?: boolean | undefined
  loop?: boolean | undefined
  playsinline?: boolean | undefined
  poster?: string | undefined
  innerHTML?: string | undefined
  textContent?: Value<string | number | undefined>
  // Element-specific attributes the list above did not have.
  /** `<input type="checkbox" switch>`: drawn as a switch. */
  switch?: boolean | undefined
  /** An `<input>`'s `<datalist>`. */
  list?: string | undefined
  accept?: string | undefined
  capture?: 'user' | 'environment' | boolean | undefined
  dirname?: string | undefined
  formaction?: string | undefined
  formmethod?: string | undefined
  formnovalidate?: boolean | undefined
  formtarget?: string | undefined
  novalidate?: boolean | undefined
  label?: string | undefined
  scope?: 'row' | 'col' | 'rowgroup' | 'colgroup' | undefined
  headers?: string | undefined
  abbr?: string | undefined
  span?: number | undefined
  cols?: number | undefined
  rows?: number | string | undefined
  wrap?: 'hard' | 'soft' | 'off' | undefined
  start?: number | undefined
  reversed?: boolean | undefined
  low?: number | undefined
  high?: number | undefined
  optimum?: number | undefined
  cite?: string | undefined
  kind?: string | undefined
  srclang?: string | undefined
  default?: boolean | undefined
  sandbox?: string | undefined
  allow?: string | undefined
  allowfullscreen?: boolean | undefined
  referrerpolicy?: string | undefined
  ping?: string | undefined
  hreflang?: string | undefined
  usemap?: string | undefined
  shadowrootmode?: 'open' | 'closed' | undefined

  [attr: `data-${string}`]: unknown
  [attr: `aria-${string}`]: unknown
  [attr: `client:${string}`]: unknown
}

export interface SVGAttributes extends HTMLAttributes {
  viewBox?: string | undefined
  xmlns?: string | undefined
  fill?: string | undefined
  stroke?: string | undefined
  'stroke-width'?: number | string | undefined
  'stroke-linecap'?: string | undefined
  'stroke-linejoin'?: string | undefined
  d?: string | undefined
  cx?: number | string | undefined
  cy?: number | string | undefined
  r?: number | string | undefined
  x?: number | string | undefined
  y?: number | string | undefined
  x1?: number | string | undefined
  y1?: number | string | undefined
  x2?: number | string | undefined
  y2?: number | string | undefined
  points?: string | undefined
  transform?: string | undefined
  'fill-rule'?: string | undefined
  'clip-rule'?: string | undefined
  offset?: number | string | undefined
  'stop-color'?: string | undefined
  gradientUnits?: string | undefined
  gradientTransform?: string | undefined
  [attr: string]: unknown
}

/**
 * A custom element (any tag with a dash) takes the HTML attributes plus its own, which Fyrqo
 * cannot know: `<pm-button variant="soft">`. Functions are reactive, as on any element.
 */
export type CustomElementAttributes = Pick<
  HTMLAttributes,
  | keyof EventAttributes
  | 'children'
  | 'ref'
  | 'class'
  | 'className'
  | 'style'
  | 'innerHTML'
  | 'textContent'
> & { [attribute: string]: unknown }

declare global {
  // Populated by fyrqo sync for custom elements with a manifest.
  interface FyrqoElementAttributes {}
}
type KnownElements = {
  [K in keyof FyrqoElementAttributes]: Omit<HTMLAttributes, keyof FyrqoElementAttributes[K]> &
    FyrqoElementAttributes[K]
}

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
  type IntrinsicElements = KnownElements & {
    // A custom element registered in HTMLElementTagNameMap (as element libraries do) keeps its own attributes.
    [K in keyof HTMLElementTagNameMap]: K extends `${string}-${string}`
      ? CustomElementAttributes
      : HTMLAttributes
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
