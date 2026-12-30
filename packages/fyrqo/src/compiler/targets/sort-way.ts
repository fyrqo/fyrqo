/** How one number or text of the items orders a list. */
export interface SortWay {
  /** From high to low: the second parameter stands first. */
  readonly descending: boolean
  /** It is compared with `<` or `>`, so it may be a text. */
  readonly compared: boolean
  /** Items that are the same for all keys come out the other way round: `a.name > b.name ? 1 : -1`. */
  readonly turned: boolean
}
