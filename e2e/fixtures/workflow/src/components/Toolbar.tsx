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
    </p>
  )
}
