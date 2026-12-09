---
'@fyrqo/dom': patch
'@fyrqo/server': patch
'@fyrqo/compiler': patch
'@fyrqo/config': patch
'fyrqo': patch
---

Islands hydrate: they adopt the HTML the server sent instead of rendering it again, so entrance animations
(`@starting-style`, CSS animations) play once, images and custom elements inside are kept, and focus, scroll and
selection survive. The server marks dynamic children inside islands with `<!--[-->…<!--]-->` (both runtimes); an
island whose HTML doesn't match is rendered from scratch, with a warning in `fyrqo dev`. Islands also always
hydrate within a bounded time: idle waits have a timer, and a `client:visible` island whose content has no box
(`display: none`) no longer waits forever. RFC 0003.
