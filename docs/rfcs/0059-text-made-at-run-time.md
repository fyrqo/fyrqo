# RFC 0059: Translating pages while they are served

- Start date: 2027-01-01
- Author(s): axxra
- Status: implemented (2027-01-01)

## Summary

`livePages()` translates the text of a database. It takes the sentences out of a finished page, translates each once,
keeps them under a fingerprint of their content, and puts them in. Until a translation exists the reader gets the
original at once. `fyrqo translator` is a translation server of your own with Mozilla's models, for `mozilla()`.

## Motivation

Catalogs hold the text of the code. The text of a blog, a shop or a news site comes from a database after the build, in
any number, so it can be in no catalog. Translating it while a page is made would add seconds to the page and repeat the
same work for each reader. `translate()` of `fyrqo/i18n` keeps results, but each loader has to call it for each field, and
the page waits.

## Design

### Sentences from the finished page

The extractor of catalogs knows which parts of a page people read. Its rules (what is a sentence, which elements belong in
one, which attributes are text, what is skipped) are now one set that the compiler and the server share. On a finished
page they give messages of the same form as in a catalog: `Read <0>all the news</0> here.`

So no loader and no component changes, a translator never sees HTML, and what it answers is escaped like any text. A
page comes back byte for byte when nothing in it is translated.

An element with a `lang` is in that language. Only those with another one than the page's are translated, unless `from`
says that the whole page is in one language.

### Where it stands

`livePages({ translator })` is an `after` hook of a page or a layout, so the files of an app say which pages are meant, and
all others are served as before. With `pages` it is the `handle` of the app and names them in one place. There is no form
that takes all pages unasked: their texts leave the app.

### The fingerprint

A text is known by the SHA-256 of its content, both languages, the glossary and a name for the translator. So nothing has
to be checked for changes: a text that changed has another key. One record holds all translations of one version of a page,
so a page reads the store once. After an edit the record before gives the sentences that stayed.

### A page without its translations

1. The answer goes out with the original, and is kept by no cache.
2. The work goes on after the answer. One request takes it, by a short lease in the store.
3. A translation that lost a tag, or is empty, is not taken.
4. After a failure the page waits before the next attempt, longer each time.

### Links in a sentence

`mozilla()` keeps numbered tags: the engine moves them with their words. Other translators get plain sentences. Their
links are found again by their own words, translated beside the sentence. Where that is not sure, the pieces before, in
and after the link are translated by themselves.

### The server

`fyrqo translator` runs the engine of Firefox as WebAssembly, one worker for each processor, and fetches Mozilla's models.
Both are checked against published hashes, and neither is a dependency of the package. It asks for a key on any address
that others can reach.

## Drawbacks

- The first reader of a language sees the original.
- On a store that shows a write elsewhere only after a while (Workers KV), so may the next ones.
- Such a page does not stream: it is read when it is whole.
- Automatic translations contain mistakes. `corrections` come before them, and pages carry `noindex` unless `index` is set.
- The hook is TypeScript. With Duoryn as the server JavaScript answers the pages it is for, and a server in Rust has none.

## Alternatives

- **Sending HTML to the translator.** Markup changes the wording of most translators, some lose it, and what comes back
  would have to be trusted as HTML.
- **A call in each loader.** Every field of every page by hand, and nothing for text that components write.
- **The models in the Worker.** It has 128 MB, and two models take most of that before the first text.
- **Translating in the browser.** Only some browsers can, and neither search engines nor readers without JavaScript get it.
