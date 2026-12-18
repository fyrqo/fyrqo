/** A second dependency belongs to its own action, even after opening the editor. */
export function show() {
  const dialog = document.createElement('dialog')
  const exportButton = document.createElement('button')
  exportButton.textContent = 'Export'
  exportButton.onclick = async () => {
    const { format } = await import('./format.ts')
    exportButton.textContent = format()
  }
  dialog.setAttribute('aria-label', 'Editor')
  const close = document.createElement('button')
  close.textContent = 'Close'
  close.onclick = () => dialog.close()
  dialog.append(exportButton, close)
  dialog.onclose = () => dialog.remove()
  document.querySelector('#tools')?.append(dialog)
  dialog.showModal()
}
