---
"fyrqo": patch
---

With client navigation, the browser loads files as it does without the router.

Changes (Pages): with client navigation, a file that a link leads to is loaded by the browser. It shows how far the download is, can stop it, and gives the file the name that your server sends (`filename*` too). Many files are known by their address, such as `/report.pdf`. Of any other the answer tells: it is not HTML, or it has `Content-Disposition: attachment`. The page stays on the screen meanwhile, also where there is a `+loading` page. Before, the router read the whole file first.

**What to do:** nothing has to change. For a file at an address without an extension your server gets two requests, and the first one ends at the headers of its answer. With `download` on the link there is only one.

Changes (Pages): with client navigation, a navigation to which no page came, such as a file or a `204`, ends with the event `fyrqo:navigate-cancel`. Before, no event came after `fyrqo:navigate-start`.

Pointing at a link does not load a file any more. A posted form whose answer breaks off has `data-nav-error`, like one without an answer, also when the answer is no page.
