// Type tests of what elements take in JSX: their events, their attributes, and the elements themselves.
import { expectTypeOf } from 'bun:test'
import type { JSX } from 'fyrqo'

export const field = (
  <input onInput={(event) => expectTypeOf(event.currentTarget.value).toEqualTypeOf<string>()} />
)
export const dropdown = (
  <select
    onChange={(event) => expectTypeOf(event.currentTarget.selectedIndex).toEqualTypeOf<number>()}
  />
)
export const form = (
  <form onSubmit={(event) => expectTypeOf(event.currentTarget.action).toEqualTypeOf<string>()} />
)
export const vector = (
  <svg
    onLoad={(event) => expectTypeOf(event.currentTarget.viewBox).toEqualTypeOf<SVGAnimatedRect>()}
  />
)
export const film = (
  <video
    preload="metadata"
    onTimeUpdate={(event) => expectTypeOf(event.currentTarget.currentTime).toEqualTypeOf<number>()}
    onEnterPictureInPicture={(event) =>
      expectTypeOf(event.pictureInPictureWindow.width).toEqualTypeOf<number>()
    }
  >
    <track kind="captions" src="/film.vtt" srclang="en" default />
  </video>
)

// Every event of TypeScript's DOM library has its attribute. WebKit's old names stand for the standard ones, and a
// name with a colon is one that Fyrqo or an app sends itself.
type Names<T> = Lowercase<Extract<keyof T, string>>
type EventsOf<M> = Exclude<`on${Names<M>}`, `onwebkit${string}` | `${string}:${string}`>
type Video = Names<JSX.IntrinsicElements['video']>
expectTypeOf<Exclude<EventsOf<HTMLVideoElementEventMap>, Video>>().toBeNever()
expectTypeOf<Exclude<EventsOf<SVGElementEventMap>, Video>>().toBeNever()
expectTypeOf<Exclude<EventsOf<MathMLElementEventMap>, Video>>().toBeNever()

// By its own name, an event is an `Event`, or what the handler says.
export const own = (
  <div
    on:ended={(event) => expectTypeOf(event).toEqualTypeOf<Event>()}
    on:picked={(event: CustomEvent<{ id: number }>) => event.detail.id}
    on:shop-change={(event) => expectTypeOf(event).toEqualTypeOf<Event>()}
  />
)
// @ts-expect-error a handler is a function
export const text = <div on:ended="save()" />
// @ts-expect-error there is no such event
export const typo = <div onEnd={() => {}} />

// The attributes that the HTML standard lists in its index, without the event handlers.
type Standard =
  | 'abbr accept accept-charset accesskey action allow allowfullscreen alpha alt as async autocapitalize autocomplete'
  | 'autocorrect autofocus autoplay blocking charset checked cite class closedby color colorspace cols colspan command'
  | 'commandfor content contenteditable controls coords crossorigin data datetime decoding default defer dir dirname'
  | 'disabled download draggable enctype enterkeyhint fetchpriority for form formaction formenctype formmethod'
  | 'formnovalidate formtarget headers headingoffset headingreset height hidden high href hreflang http-equiv id'
  | 'imagesizes imagesrcset inert inputmode integrity is ismap itemid itemprop itemref itemscope itemtype kind label'
  | 'lang list loading loop low max maxlength media method min minlength multiple muted name nomodule nonce novalidate'
  | 'open optimum pattern ping placeholder playsinline popover popovertarget popovertargetaction poster preload'
  | 'readonly referrerpolicy rel required reversed rows rowspan sandbox scope selected shadowrootclonable'
  | 'shadowrootcustomelementregistry shadowrootdelegatesfocus shadowrootmode shadowrootserializable shape size sizes'
  | 'slot span spellcheck src srcdoc srclang srcset start step style tabindex target title translate type usemap value'
  | 'width wrap writingsuggestions'
type Words<S extends string> = S extends `${infer First} ${infer Rest}` ? First | Words<Rest> : S
expectTypeOf<Words<'a b'>>().toEqualTypeOf<'a' | 'b'>()
expectTypeOf<Exclude<Words<Standard>, keyof JSX.IntrinsicElements['div']>>().toBeNever()

export const document = (
  <>
    <script src="/a.js" defer />
    <script src="/b.js" async type="module" />
    <meta property="og:title" content="Shop" />
    <link rel="preload" as="image" imagesrcset="/a.avif 1x" imagesizes="100vw" />
    <div itemscope itemtype="https://schema.org/Product">
      <b itemprop="name">Chair</b>
    </div>
    <iframe srcdoc="<p>Hi" title="Hello" />
    <object data="/a.pdf" type="application/pdf" title="Terms" />
    <dialog closedby="any" />
    <input size={10} />
    <input type="file" webkitdirectory />
    <input type="checkbox" indeterminate />
    <form accept-charset="utf-8" />
  </>
)
// @ts-expect-error a value that the attribute does not have
export const wrong = <dialog closedby="all" />

// Formulas.
export const half = (
  <math display="block">
    <mfrac linethickness="2px">
      <mi ref={(el) => expectTypeOf(el.tagName).toEqualTypeOf<string>()}>a</mi>
      <mn>2</mn>
    </mfrac>
  </math>
)
