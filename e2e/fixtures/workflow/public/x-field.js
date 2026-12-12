/**
 * A form-associated custom element, written the way a component library writes one: its text field is in its
 * shadow root, its value goes to the form through `ElementInternals`, and its `value` attribute is the default,
 * which it shows when the attribute is set or changed. It has no `formResetCallback`: what the visitor typed
 * stays until something replaces the element or changes the attribute.
 */
customElements.define(
  'x-field',
  class extends HTMLElement {
    static formAssociated = true
    static observedAttributes = ['value']
    #internals = this.attachInternals()
    #input = document.createElement('input')

    constructor() {
      super()
      this.attachShadow({ mode: 'open' }).append(this.#input)
      this.#internals.setFormValue('')
      this.#input.addEventListener('input', () => this.#internals.setFormValue(this.#input.value))
    }

    connectedCallback() {
      this.#input.setAttribute('aria-label', this.getAttribute('label') ?? '')
    }

    attributeChangedCallback(_name, _old, value) {
      this.#input.value = value ?? ''
      this.#internals.setFormValue(this.#input.value)
    }
  },
)
