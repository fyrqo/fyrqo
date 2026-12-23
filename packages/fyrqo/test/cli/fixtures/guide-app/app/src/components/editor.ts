/** Opens the editor in a dialog with a label and a button that closes it. */
export function show(): void {
  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-label', 'Editor')
  const close = document.createElement('button')
  close.textContent = 'Close'
  close.onclick = () => dialog.close()
  dialog.append(close)
  document.body.append(dialog)
  dialog.showModal()
}
