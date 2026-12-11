import './setup.ts'
import { describe, expect, test } from 'bun:test'
import { mergeHead, morph } from '../../src/dom/morph.ts'

const parse = (html: string): HTMLElement => {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html')
  return doc.body
}
const live = (html: string): HTMLElement => {
  const el = document.createElement('body')
  el.innerHTML = html
  return el
}

describe('morph', () => {
  test('keeps unchanged nodes and patches only what differs', () => {
    const body = live(
      '<header id="h"><a href="/a" aria-current="page">A</a><a href="/b">B</a></header><main><h1>A</h1><p>one</p></main>',
    )
    const header = body.querySelector('header')
    const linkB = body.querySelectorAll('a')[1]
    morph(
      body,
      parse(
        '<header id="h"><a href="/a">A</a><a href="/b" aria-current="page">B</a></header><main><h1>B</h1><p>two</p><p>three</p></main>',
      ),
    )
    expect(body.querySelector('header')).toBe(header)
    expect(body.querySelectorAll('a')[1]).toBe(linkB)
    expect(linkB?.getAttribute('aria-current')).toBe('page')
    expect(body.querySelector('a')?.hasAttribute('aria-current')).toBe(false)
    expect(body.innerHTML).toBe(
      '<header id="h"><a href="/a">A</a><a href="/b" aria-current="page">B</a></header><main><h1>B</h1><p>two</p><p>three</p></main>',
    )
  })

  test('islands with the same inputs are left alone; changed ones are replaced', () => {
    const body = live(
      '<fyrqo-island data-c="/x.js" data-e="X" data-p="{}"><b>live state</b></fyrqo-island><fyrqo-island data-c="/y.js" data-e="Y" data-p="{&quot;n&quot;:1}"><i>1</i></fyrqo-island>',
    )
    const [x, y] = body.querySelectorAll('fyrqo-island')
    morph(
      body,
      parse(
        '<fyrqo-island data-c="/x.js" data-e="X" data-p="{}"><b>server</b></fyrqo-island><fyrqo-island data-c="/y.js" data-e="Y" data-p="{&quot;n&quot;:2}"><i>2</i></fyrqo-island>',
      ),
    )
    const [x2, y2] = body.querySelectorAll('fyrqo-island')
    expect(x2).toBe(x)
    expect(x2?.textContent).toBe('live state')
    expect(y2).not.toBe(y)
    expect(y2?.textContent).toBe('2')
  })

  test('data-persist elements survive; data-fyrqo-keep elements are not removed', () => {
    const body = live(
      '<div data-persist="player">playing</div><div data-fyrqo-keep>announcer</div><p>old</p>',
    )
    const player = body.firstElementChild
    morph(body, parse('<div data-persist="player">fresh</div><p>new</p>'))
    expect(body.firstElementChild).toBe(player)
    expect(player?.textContent).toBe('playing')
    expect(body.textContent).toContain('announcer')
    expect(body.textContent).toContain('new')
  })

  test('elements are matched by id across moves; scripts are recreated so they run', () => {
    const body = live('<p id="a">A</p><p id="b">B</p>')
    const a = body.querySelector('#a')
    morph(body, parse('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 1</script>'))
    expect(body.querySelector('#a')).toBe(a)
    expect(body.lastElementChild?.tagName).toBe('SCRIPT')
    expect(body.innerHTML).toBe('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 1</script>')
    // A changed inline script is replaced by a fresh element.
    const script = body.querySelector('script')
    morph(body, parse('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 2</script>'))
    expect(body.querySelector('script')).not.toBe(script)
    // A script another one is put before has run already: it stays the element it is, and only the new one is
    // added (a host that adds a script of its own to some pages, before the island loader).
    const ran = body.querySelector('script')
    morph(
      body,
      parse(
        '<p id="b">B</p><p id="a">A!</p><script src="/host.js"></script><script>window.__ran = 2</script>',
      ),
    )
    const scripts = [...body.querySelectorAll('script')]
    expect(scripts.map((s) => s.getAttribute('src') ?? '')).toEqual(['/host.js', ''])
    expect(scripts[1] === ran).toBe(true)
    // And it stays when the other one goes again.
    morph(body, parse('<p id="b">B</p><p id="a">A!</p><script>window.__ran = 2</script>'))
    expect(body.querySelectorAll('script').length).toBe(1)
    expect(body.querySelector('script')).toBe(ran)
    // Different element types are replaced, text and comments updated in place.
    morph(body, parse('<section>s</section><!--c-->text'))
    expect(body.innerHTML).toBe('<section>s</section><!--c-->text')
  })
})

test('mergeHead puts kept and new tags in the next page order, reusing kept nodes', () => {
  document.head.innerHTML =
    '<meta charset="utf-8"><style>p{color:red}</style><style>p{color:blue}</style><meta name="old">'
  const [, red, blue] = [...document.head.children]
  const next = new DOMParser().parseFromString(
    '<html><head><meta charset="utf-8"><style>p{color:blue}</style><link rel="icon" href="/i.svg"><style>p{color:red}</style><title>B</title></head><body></body></html>',
    'text/html',
  )
  mergeHead(next)
  const tags = [...document.head.children].map((el) => el.outerHTML)
  expect(tags).toEqual([
    '<meta charset="utf-8">',
    '<style>p{color:blue}</style>',
    '<link rel="icon" href="/i.svg">',
    '<style>p{color:red}</style>',
    '<title>B</title>',
  ])
  // The same style elements, moved, not recreated.
  expect(document.head.children[1]).toBe(blue as Element)
  expect(document.head.children[3]).toBe(red as Element)
})
