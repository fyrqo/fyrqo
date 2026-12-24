import { onMount } from 'fyrqo'
import { searchParam } from 'fyrqo/store'

/** A toolbar that stays mounted from page to page and shows the filter in the URL (`?filter=`). */
export function Toolbar() {
  const filter = searchParam('filter', 'all')
  onMount(() => {
    document.documentElement.dataset.toolbar = 'live'
  })
  return (
    <p class="toolbar">
      Showing <output>{filter.value}</output>
      <button type="button" popovertarget="choose">
        Choose
      </button>
      <span id="choose" popover>
        <button type="button" onClick={() => (filter.value = 'open')}>
          Open
        </button>
      </span>
    </p>
  )
}
