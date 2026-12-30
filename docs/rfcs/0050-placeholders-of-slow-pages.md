# RFC 0050: Placeholders only for slow pages

- Start date: 2026-12-29
- Author(s): axxra
- Status: implemented (2026-12-30; accepted on 2026-12-29, the founder asked for the flicker to be repaired at its root)

## Summary

A `+loading` page takes the place of the page on screen after `navigation.loadingAfter`, 500 ms by default, and no longer
after `navigation.showAfter`.

## Motivation

One time decided two things: when the progress indicator shows, and when the page on screen gives way to a placeholder.
An indicator beside the page may show early, because nothing else moves. A placeholder hides what the visitor reads.
On a connection where a page takes 200 ms it was there for 80 ms: the text went, grey boxes came, and the next text
came. The founder reported this as a flicker between two pages of the docs.

## Design

- `navigation.loadingAfter`: milliseconds, a number of at least 0. Default `NAV_LOADING_AFTER`, 500.
- `navigation.showAfter` stays as it is: `<html data-nav>` and the progress, after 120 ms.
- Neither time holds a page back. A page that is there is shown at once, also when a placeholder has just come.
- An app that wants the placeholder as early as before writes `loadingAfter: 120`.

## Drawbacks

The page on screen stays up to 380 ms longer on a slow connection. The progress indicator tells of the wait meanwhile.

## Alternatives

- **A shortest time for the placeholder.** It would hold back a page that is ready.
- **A later `showAfter` for both.** A click would have no answer for half a second.
