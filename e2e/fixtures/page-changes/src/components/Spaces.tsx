import { onMount } from 'fyrqo'

/** Works the menu of the shell as the script of a template does: once, on the elements that are there. */
export function Spaces() {
  onMount(() => {
    const name = document.getElementById('space')
    for (const item of document.querySelectorAll('#spaces button'))
      item.addEventListener('click', () => {
        if (name) name.textContent = item.textContent
      })
  })
  return null
}
