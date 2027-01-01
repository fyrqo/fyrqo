import { expect, test } from 'bun:test'
import { pageTexts } from '../../src/i18n/page.ts'

const from = { from: 'en', to: 'de' }
const texts = (html: string) => pageTexts(html, from).texts.map((t) => t.text)
/** Every text in capitals, its tags as they are. */
const loud = (html: string) => {
  const page = pageTexts(html, from)
  return page.fill(page.texts.map((t) => t.text.toUpperCase()))
}

test('a sentence is one text with its elements as numbered tags', () => {
  expect(
    texts('<p>Start free, upgrade to <strong class="x">20 seats</strong>.<br>Now.</p>'),
  ).toEqual(['Start free, upgrade to <0>20 seats</0>.<1/>Now.'])
  expect(loud('<p>\n  Go <a href="/a?b=1&amp;c=2">there</a> &amp; back\n</p>')).toBe(
    '<p>\n  GO <a href="/a?b=1&amp;c=2">THERE</a> &amp; BACK\n</p>',
  )
})

test('elements side by side are texts of their own, and tags around a sentence are no part of it', () => {
  expect(
    texts('<nav><a href="/">Home</a> <a href="/shop">Shop</a> | <a href="/x"><b>New</b></a></nav>'),
  ).toEqual(['Home', 'Shop', 'New'])
  expect(texts('<li><span><em>Only this</em></span></li>')).toEqual(['Only this'])
})

test('attributes, the title and the description are texts, addresses and numbers are not', () => {
  const html =
    '<head><title>A &amp; B</title><meta name="description" content="What it is"><meta property="og:image" content="https://x.dev/a.png"><meta name="viewport" content="width=device-width"></head><p>12.50</p><p>https://x.dev</p><img src="a.png" alt="A blue shirt"><input placeholder="Search" value="kept">'
  expect(texts(html)).toEqual(['A & B', 'What it is', 'A blue shirt', 'Search'])
  expect(loud(html)).toBe(
    html
      .replace('A &amp; B', 'A &amp; B')
      .replace('What it is', 'WHAT IT IS')
      .replace('A blue shirt', 'A BLUE SHIRT')
      .replace('"Search"', '"SEARCH"'),
  )
})

test('code, scripts, other languages and what says so stay as they are', () => {
  const html =
    '<html lang="en"><p translate="no">Fyrqo <b>one</b></p><pre>let a</pre><script>if (a < b) "<p>no</p>"</script><style>p{}</style><p lang="de">Guten Tag</p><svg><text>draw</text></svg><textarea>typed</textarea></html>'
  expect(texts(html)).toEqual([])
  expect(loud(html)).toBe(html)
  expect(
    pageTexts('<p>Run <code>bun <i>dev</i></code> or <img alt=""> first</p>', from).texts[0],
  ).toEqual({
    text: 'Run <0/> or <1/> first',
    lang: 'en',
    kept: { 0: 'bun dev' },
  })
  expect(texts('<p>Run <code>bun <i>dev</i></code> first</p>')).toEqual(['Run <0/> first'])
  expect(loud('<p>Run <code>bun dev</code> first</p>')).toBe(
    '<p>RUN <code>bun dev</code> FIRST</p>',
  )
})

test('an attribute of an element in a sentence is changed where the sentence puts it', () => {
  const page = pageTexts('<p>See <a title="The shop" href="/s">this</a> or <i>that</i></p>', from)
  expect(page.texts.map((t) => t.text)).toEqual(['The shop', 'See <0>this</0> or <1>that</1>'])
  expect(page.fill(['Der Laden', '<1>Jenes</1> oder <0>dies</0>'])).toBe(
    '<p><i>Jenes</i> oder <a title="Der Laden" href="/s">dies</a></p>',
  )
})

test('a translation that loses a tag, doubles one or crosses them leaves the original', () => {
  const html = '<p>A <b>b</b> c <i>d</i></p>'
  for (const bad of [
    'a b c d',
    'a <0>b</0> c',
    'a <0>b <1>c</0> d</1>',
    'a <0>b</0><0>b</0> <1>d</1>',
    '<2>x</2>',
    'a b <0></0> c <1>d</1>',
  ])
    expect(pageTexts(html, from).fill([bad])).toBe(html)
})

test('a translation is text: it can bring no element and no attribute of its own', () => {
  const page = pageTexts('<p title="Hint">Text</p>', from)
  expect(page.fill(['" onclick="x', '<img src=x onerror=y><script>z</script>'])).toBe(
    '<p title="&quot; onclick=&quot;x">&lt;img src=x onerror=y&gt;&lt;script&gt;z&lt;/script&gt;</p>',
  )
})

test('broken HTML is read to its end and comes back as it was', () => {
  for (const html of [
    '<p>One <b>two<p>three</b> four',
    '</p>x</b>',
    '<p title="a',
    'a < b and c > d',
    '<!-- open',
    '<script>x',
    '<a><div>Hi there</div></a>',
    '',
  ])
    expect(pageTexts(html, from).fill([])).toBe(html)
})

test('without `from` only the parts with another `lang` are read, and `lang` and `dir` say what they show', () => {
  const html =
    '<html lang="ar" dir="rtl"><h1>مرحبا <span lang="en">Blue shirt</span></h1><article dir="ltr" lang="en"><h2>Soft</h2><p>It is <i lang="fr">très</i> soft.</p><blockquote lang="fr">Une chemise</blockquote></article><p>نص</p></html>'
  const page = pageTexts(html, { to: 'ar' })
  expect(page.texts.map((t) => [t.lang, t.text])).toEqual([
    ['en', 'Blue shirt'],
    ['en', 'Soft'],
    ['en', 'It is <0/> soft.'],
    ['fr', 'Une chemise'],
  ])
  expect(page.fill(['A', 'B', 'C <0/>', 'D'])).toBe(
    '<html lang="ar" dir="rtl"><h1>مرحبا <span lang="ar">A</span></h1><article dir="rtl" lang="ar"><h2>B</h2><p>C <i lang="fr">très</i></p><blockquote lang="ar">D</blockquote></article><p>نص</p></html>',
  )
  // One text is missing: a voice reads the part as what most of it is.
  expect(page.fill(['A', 'B', null, 'D'])).toContain('<article dir="ltr" lang="en"><h2>B</h2>')
  expect(page.fill([])).toBe(html)
})

test('a page that shows its original says so, an island and its marks stay', () => {
  const html =
    '<html lang="de"><p>Hello</p><fyrqo-island data-p="{}"><button>Buy</button></fyrqo-island></html>'
  const page = pageTexts(html, from)
  expect(page.texts).toHaveLength(1)
  expect(page.fill([])).toContain('<html lang="en"><p>Hello')
  expect(page.fill(['Hallo'])).toBe(html.replace('Hello', 'Hallo'))
})

test('a streamed part has the language of the place it belongs to', () => {
  const html =
    '<article lang="en"><fyrqo-suspense id="fq3"><p>Wait</p></fyrqo-suspense></article><template data-fq="3"><p>Done</p></template><template><p>No</p></template>'
  expect(pageTexts(html, { to: 'de' }).texts.map((t) => t.text)).toEqual(['Wait', 'Done'])
})

test('a tag that somebody wrote as text is text', () => {
  const html = '<p>Type &lt;0&gt; or \\&lt;1&gt; {x} <b>here</b></p>'
  const page = pageTexts(html, from)
  expect(page.texts[0]?.text).toBe('Type \\<0> or \\\\\\<1> \\{x} <0>here</0>')
  expect(page.fill(page.texts.map((t) => t.text))).toBe(html)
})

test('of the tags for shared links only the words are texts', () => {
  const meta = (name: string, content: string) => `<meta property="${name}" content="${content}">`
  const html = [
    ['og:title', 'Blue shirt'],
    ['og:locale', 'en_US'],
    ['og:locale:alternate', 'de_DE'],
    ['og:type', 'website'],
    ['og:image:width', '1200 px'],
    ['og:image:alt', 'A shirt'],
    ['twitter:card', 'summary'],
    ['twitter:description', 'Soft'],
  ]
    .map(([n, c]) => meta(n ?? '', c ?? ''))
    .join('')
  expect(texts(html)).toEqual(['Blue shirt', 'A shirt', 'Soft'])
})
