import { textSize } from '../prefs.ts'

/** A reader preference: rendered into `<html data-text-size>` on the server, no flash. */
export function TextSize() {
  return (
    <button
      type="button"
      aria-pressed={textSize.value === 'large'}
      onClick={() => {
        textSize.value = textSize.value === 'large' ? 'normal' : 'large'
      }}
    >
      Larger text
    </button>
  )
}
