import { onMount, signal } from 'fyrqo'
import { Image } from 'fyrqo/image'

/** Finding 77: `<Image>` and a native `<img>` bound to the same record, which then changes. */
export function RecordImage() {
  const person = signal({ src: '/Ada.png', alt: 'Ada', width: 64 })
  onMount(() => {
    document.getElementById('image')?.setAttribute('data-ready', '')
  })
  return (
    <section id="image">
      <Image src={person.value.src} alt={person.value.alt} width={person.value.width} />
      <img
        class="native"
        src={person.value.src}
        alt={person.value.alt}
        width={person.value.width}
        height={person.value.width}
      />
      <button
        type="button"
        class="next"
        onClick={() => (person.value = { src: '/Bea.png', alt: 'Bea', width: 96 })}
      >
        Bea
      </button>
      <button
        type="button"
        class="last"
        onClick={() => (person.value = { src: '/Cy.png', alt: 'Cy', width: 96 })}
      >
        Cy
      </button>
    </section>
  )
}
