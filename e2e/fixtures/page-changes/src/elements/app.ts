/**
 * The shell of a component library: it draws its parts by slots, notes on itself and on one of them how, and shows its
 * menu for phones over the page.
 */
class App extends HTMLElement {
  static observedAttributes = ['open']
  connectedCallback() {
    if (!this.shadowRoot) {
      const root = this.attachShadow({ mode: 'open' })
      root.innerHTML =
        '<slot name="side"></slot><slot></slot><dialog><slot name="menu"></slot></dialog>'
    }
    this.setAttribute('data-size', innerWidth > 640 ? 'desktop' : 'phone')
    this.querySelector('aside')?.setAttribute('data-shown', '')
    this.attributeChangedCallback()
  }
  attributeChangedCallback() {
    const menu = this.shadowRoot?.querySelector('dialog')
    if (this.hasAttribute('open')) menu?.showModal()
    else menu?.close()
  }
}
customElements.define('x-app', App)
