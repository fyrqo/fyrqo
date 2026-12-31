/**
 * JSX type definitions. Fyrqo compiles JSX away at build time, so there is no runtime
 * `jsx()` function: these types only drive editor checking and completion.
 */
import type { ReadonlySignal } from './reactive.ts'

type Booleanish = boolean | 'true' | 'false'
type Value<T> = T | (() => T) | { readonly value: T }

export type EventHandler<E extends Event, T extends EventTarget = HTMLElement> = (
  event: E & { currentTarget: T },
) => void

/** A method's parameter also takes a handler of a narrower event: `(event: CustomEvent<Change>) => …`. */
interface AnyEventHandler {
  handle(event: Event): void
}

/** Every event of TypeScript's DOM library, in the spelling of JSX (`intrinsic-events.test-d.tsx` compares them). */
interface EventAttributes<T extends EventTarget = HTMLElement> {
  onClick?: EventHandler<MouseEvent, T> | undefined
  onDblClick?: EventHandler<MouseEvent, T> | undefined
  onContextMenu?: EventHandler<MouseEvent, T> | undefined
  onMouseDown?: EventHandler<MouseEvent, T> | undefined
  onMouseUp?: EventHandler<MouseEvent, T> | undefined
  onMouseEnter?: EventHandler<MouseEvent, T> | undefined
  onMouseLeave?: EventHandler<MouseEvent, T> | undefined
  onMouseMove?: EventHandler<MouseEvent, T> | undefined
  onMouseOver?: EventHandler<MouseEvent, T> | undefined
  onMouseOut?: EventHandler<MouseEvent, T> | undefined
  onPointerDown?: EventHandler<PointerEvent, T> | undefined
  onPointerUp?: EventHandler<PointerEvent, T> | undefined
  onPointerMove?: EventHandler<PointerEvent, T> | undefined
  onPointerEnter?: EventHandler<PointerEvent, T> | undefined
  onPointerLeave?: EventHandler<PointerEvent, T> | undefined
  onTouchStart?: EventHandler<TouchEvent, T> | undefined
  onTouchEnd?: EventHandler<TouchEvent, T> | undefined
  onTouchMove?: EventHandler<TouchEvent, T> | undefined
  onKeyDown?: EventHandler<KeyboardEvent, T> | undefined
  onKeyUp?: EventHandler<KeyboardEvent, T> | undefined
  onFocus?: EventHandler<FocusEvent, T> | undefined
  onBlur?: EventHandler<FocusEvent, T> | undefined
  onFocusIn?: EventHandler<FocusEvent, T> | undefined
  onFocusOut?: EventHandler<FocusEvent, T> | undefined
  onInput?: EventHandler<InputEvent, T> | undefined
  onChange?: EventHandler<Event, T> | undefined
  onSubmit?: EventHandler<SubmitEvent, T> | undefined
  onReset?: EventHandler<Event, T> | undefined
  onScroll?: EventHandler<Event, T> | undefined
  onWheel?: EventHandler<WheelEvent, T> | undefined
  onLoad?: EventHandler<Event, T> | undefined
  onError?: EventHandler<Event, T> | undefined
  onToggle?: EventHandler<ToggleEvent, T> | undefined
  onAnimationEnd?: EventHandler<AnimationEvent, T> | undefined
  onTransitionEnd?: EventHandler<TransitionEvent, T> | undefined
  onAuxClick?: EventHandler<MouseEvent, T> | undefined
  onPointerCancel?: EventHandler<PointerEvent, T> | undefined
  onPointerOver?: EventHandler<PointerEvent, T> | undefined
  onPointerOut?: EventHandler<PointerEvent, T> | undefined
  onGotPointerCapture?: EventHandler<PointerEvent, T> | undefined
  onLostPointerCapture?: EventHandler<PointerEvent, T> | undefined
  onTouchCancel?: EventHandler<TouchEvent, T> | undefined
  onBeforeInput?: EventHandler<InputEvent, T> | undefined
  onInvalid?: EventHandler<Event, T> | undefined
  onSelect?: EventHandler<Event, T> | undefined
  onFormData?: EventHandler<FormDataEvent, T> | undefined
  onCompositionStart?: EventHandler<CompositionEvent, T> | undefined
  onCompositionUpdate?: EventHandler<CompositionEvent, T> | undefined
  onCompositionEnd?: EventHandler<CompositionEvent, T> | undefined
  onCopy?: EventHandler<ClipboardEvent, T> | undefined
  onCut?: EventHandler<ClipboardEvent, T> | undefined
  onPaste?: EventHandler<ClipboardEvent, T> | undefined
  onDrag?: EventHandler<DragEvent, T> | undefined
  onDragStart?: EventHandler<DragEvent, T> | undefined
  onDragEnd?: EventHandler<DragEvent, T> | undefined
  onDragEnter?: EventHandler<DragEvent, T> | undefined
  onDragLeave?: EventHandler<DragEvent, T> | undefined
  onDragOver?: EventHandler<DragEvent, T> | undefined
  onDrop?: EventHandler<DragEvent, T> | undefined
  onScrollEnd?: EventHandler<Event, T> | undefined
  /** `<dialog>` and popovers. */
  onBeforeToggle?: EventHandler<ToggleEvent, T> | undefined
  onCancel?: EventHandler<Event, T> | undefined
  onClose?: EventHandler<Event, T> | undefined
  /** Invoker commands (`command` / `commandfor`). */
  onCommand?: EventHandler<Event, T> | undefined
  /** `hidden="until-found"` content found by find-in-page or a fragment link. */
  onBeforeMatch?: EventHandler<Event, T> | undefined
  onContentVisibilityAutoStateChange?: EventHandler<Event, T> | undefined
  onAnimationStart?: EventHandler<AnimationEvent, T> | undefined
  onAnimationIteration?: EventHandler<AnimationEvent, T> | undefined
  onAnimationCancel?: EventHandler<AnimationEvent, T> | undefined
  onTransitionStart?: EventHandler<TransitionEvent, T> | undefined
  onTransitionRun?: EventHandler<TransitionEvent, T> | undefined
  onTransitionCancel?: EventHandler<TransitionEvent, T> | undefined
  /** `<audio>` and `<video>`. */
  onAbort?: EventHandler<UIEvent, T> | undefined
  onCanPlay?: EventHandler<Event, T> | undefined
  onCanPlayThrough?: EventHandler<Event, T> | undefined
  onCueChange?: EventHandler<Event, T> | undefined
  onDurationChange?: EventHandler<Event, T> | undefined
  onEmptied?: EventHandler<Event, T> | undefined
  onEncrypted?: EventHandler<MediaEncryptedEvent, T> | undefined
  onEnded?: EventHandler<Event, T> | undefined
  onEnterPictureInPicture?: EventHandler<PictureInPictureEvent, T> | undefined
  onLeavePictureInPicture?: EventHandler<PictureInPictureEvent, T> | undefined
  onLoadedData?: EventHandler<Event, T> | undefined
  onLoadedMetadata?: EventHandler<Event, T> | undefined
  onLoadStart?: EventHandler<Event, T> | undefined
  onPause?: EventHandler<Event, T> | undefined
  onPlay?: EventHandler<Event, T> | undefined
  onPlaying?: EventHandler<Event, T> | undefined
  onProgress?: EventHandler<ProgressEvent, T> | undefined
  onRateChange?: EventHandler<Event, T> | undefined
  onSeeked?: EventHandler<Event, T> | undefined
  onSeeking?: EventHandler<Event, T> | undefined
  onStalled?: EventHandler<Event, T> | undefined
  onSuspend?: EventHandler<Event, T> | undefined
  onTimeUpdate?: EventHandler<Event, T> | undefined
  onVolumeChange?: EventHandler<Event, T> | undefined
  onWaiting?: EventHandler<Event, T> | undefined
  onWaitingForKey?: EventHandler<Event, T> | undefined
  /** `<canvas>`. */
  onContextLost?: EventHandler<Event, T> | undefined
  onContextRestored?: EventHandler<Event, T> | undefined
  /** The others. */
  onFullscreenChange?: EventHandler<Event, T> | undefined
  onFullscreenError?: EventHandler<Event, T> | undefined
  onKeyPress?: EventHandler<KeyboardEvent, T> | undefined
  onPointerRawUpdate?: EventHandler<Event, T> | undefined
  onResize?: EventHandler<UIEvent, T> | undefined
  onSecurityPolicyViolation?: EventHandler<SecurityPolicyViolationEvent, T> | undefined
  onSelectionChange?: EventHandler<Event, T> | undefined
  onSelectStart?: EventHandler<Event, T> | undefined
  onSlotChange?: EventHandler<Event, T> | undefined

  /** Any event by its own name, `on:shop-change`. Give the event a type where it is more than an `Event`. */
  [event: `on:${string}`]: AnyEventHandler['handle'] | undefined
}

export type ClassValue =
  string | Record<string, unknown> | (string | false | null | undefined)[] | undefined

export interface HTMLAttributes<T extends EventTarget = HTMLElement> extends EventAttributes<T> {
  children?: JSX.Element | undefined
  ref?: ((el: T) => void) | undefined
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
  contenteditable?: Booleanish | 'plaintext-only' | '' | undefined
  writingsuggestions?: Booleanish | undefined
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
  headingoffset?: number | undefined
  headingreset?: boolean | undefined
  /** Microdata: what an element says about an item, for search engines. */
  itemscope?: boolean | undefined
  itemtype?: string | undefined
  itemprop?: string | undefined
  itemid?: string | undefined
  itemref?: string | undefined
  /** Invoker commands: the element `commandfor` names runs `command` when this button is pressed. */
  command?: string | undefined
  commandfor?: string | undefined
  /** The popover to show while the pointer or the focus rests on this link or button. */
  interestfor?: string | undefined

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
  ismap?: boolean | undefined
  shape?: 'rect' | 'circle' | 'poly' | 'default' | undefined
  coords?: string | undefined
  shadowrootmode?: 'open' | 'closed' | undefined
  shadowrootdelegatesfocus?: boolean | undefined
  shadowrootclonable?: boolean | undefined
  shadowrootserializable?: boolean | undefined
  shadowrootcustomelementregistry?: string | undefined
  /** `<script>`, and `<link rel="preload">`. */
  async?: boolean | undefined
  defer?: boolean | undefined
  nomodule?: boolean | undefined
  blocking?: string | undefined
  imagesrcset?: string | undefined
  imagesizes?: string | undefined
  /** The colour of a `<link rel="mask-icon">`. */
  color?: string | undefined
  /** `<meta property="og:title">`. */
  property?: string | undefined
  /** `<audio>` and `<video>`. */
  preload?: 'none' | 'metadata' | 'auto' | '' | undefined
  controlslist?: string | undefined
  disablepictureinpicture?: boolean | undefined
  disableremoteplayback?: boolean | undefined
  /** `<iframe>`, with the two that embed codes still have. */
  srcdoc?: string | undefined
  frameborder?: number | string | undefined
  scrolling?: 'yes' | 'no' | 'auto' | undefined
  /** `<object>`. */
  data?: string | undefined
  /** `<dialog>`. */
  closedby?: 'any' | 'closerequest' | 'none' | undefined
  /** `<form>` and its fields. */
  'accept-charset'?: string | undefined
  formenctype?: string | undefined
  size?: number | string | undefined
  webkitdirectory?: boolean | undefined
  alpha?: boolean | undefined
  colorspace?: 'limited-srgb' | 'display-p3' | undefined
  /** A property of a checkbox: neither on nor off. */
  indeterminate?: Value<boolean | undefined>

  [attr: `data-${string}`]: unknown
  [attr: `aria-${string}`]: unknown
  [attr: `client:${string}`]: unknown
}

export interface SVGAttributes<T extends SVGElement = SVGElement> extends HTMLAttributes<T> {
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

/** The elements of a formula. */
interface MathMLAttributes<T extends MathMLElement> extends HTMLAttributes<T> {
  display?: 'block' | 'inline' | undefined
  [attr: string]: unknown
}

/**
 * A custom element (any tag with a dash) takes the HTML attributes plus its own, which Fyrqo
 * cannot know: `<pm-button variant="soft">`. An array or an object is given to the element as a property in an island,
 * and as JSON text elsewhere. Functions are reactive, as on any element: give the element one of its own with `ref`.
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
  type Element =
    | Node
    | string
    | number
    | boolean
    | null
    | undefined
    | ReadonlySignal<Element>
    | (() => Element)
    | Element[]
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
      : HTMLAttributes<HTMLElementTagNameMap[K]>
  } & {
    [K in Exclude<keyof SVGElementTagNameMap, keyof HTMLElementTagNameMap>]: SVGAttributes<
      SVGElementTagNameMap[K]
    >
  } & {
    [K in Exclude<keyof MathMLElementTagNameMap, keyof HTMLElementTagNameMap>]: MathMLAttributes<
      MathMLElementTagNameMap[K]
    >
  } & {
    [tag: `${string}-${string}`]: CustomElementAttributes
  }
}

/** A function component. Without a type argument, one that takes no props. */
export type Component<P = Record<string, never>> = (props: P) => JSX.Element

/** Props for components that accept children: `ParentProps` for these alone, `ParentProps<{ title: string }>` for more. */
export type ParentProps<P = unknown> = P & { children?: JSX.Element }
