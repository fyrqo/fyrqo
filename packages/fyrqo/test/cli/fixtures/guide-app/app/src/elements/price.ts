export class ShopPrice extends HTMLElement {
  connectedCallback(): void {
    this.setAttribute('role', 'text')
  }
}
customElements.define('shop-price', ShopPrice)
