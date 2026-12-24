---
"fyrqo": patch
---

What a visitor types before an island is ready stays where they typed it. Text in the middle of a field no longer moves to its end as the island starts, and an input method for Japanese, Chinese or Korean keeps what it works on.

Changes (Pages): while a press on an island waits for its code, `<fyrqo-island>` has `aria-busy="true"`. If the code cannot be loaded, or has not come after 5 seconds, the browser sends the form that the press was meant for by itself, as it does without JavaScript. Before, nothing told the visitor to wait, and the press was lost.

**What to do:**

- Give each form in an island `method="post"` or an `action` with a path, such as `/search`. The browser sends only those. It leaves a form with `action="#"` to your code.
- Style `fyrqo-island[aria-busy]`, for example with a paler button, so that visitors on a slow connection see that their press counts.
- If your own code sets `aria-busy` on `<fyrqo-island>`, use a class or an attribute of your own instead.

Changes (Pages): a form is sent once, however often its button is pressed before the island is ready. Before, each of the presses sent it as soon as the code was there. A button outside of the island that sends the form (`form="…"`) comes with it: its `name`, its `value` and its `formaction`.

**What to do:** give `type="button"` to a button inside a form that does something else, such as `+`. Each press on it counts then.

Changes (Pages): what was typed in a field before its island was ready is told as one `input` event for the field, with all of the text. If the visitor has left the field, a `change` follows. Before, there was one `input` event for each letter. A handler that reads `event.currentTarget.value` does the same as before.

Changes (Pages): the `url` of a page, a layout or an error page that is an island is a `URL` in the browser too, and so is a prop named `url` that you pass on, `<Nav url={url} />`. Before, the browser got the address as text, so `url.searchParams` stopped the island there.

**What to do:** remove `new URL(url)` in islands if you like; it still works. An island that used `url` as text in the browser, as in `url.startsWith('/')`, reads `url.pathname` or `url.href` now. The type said `URL` before, too.

Changes (Pages): in the HTML, such an island has one more attribute, `data-u="1"`.

The loader that wakes islands grows by 0.1 KB (Brotli). It is inline in each page that has one, as before.

`fyrqo dev` warns when an island gets a promise, a `Map`, a `Set` or a `URL`, also inside of an object or a list: they reach the browser as `{}` or as text.
