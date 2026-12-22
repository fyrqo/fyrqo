import { expectTypeOf } from 'bun:test'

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
