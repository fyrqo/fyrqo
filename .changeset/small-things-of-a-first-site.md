---
"fyrqo": patch
---

Changes (Build): the `404.html` of a static site is made for the address `/404`. A `head` function that writes its `url` into a link or `og:url` put `/__fyrqo_404__` there, a name of Fyrqo's own. In an app with a route such as `/[year]` or `/[...rest]`, that route's page became the `404.html`; now it is always the page for an address without a route.

`fyrqo preview` of a static site takes the headers of a build that ran beside it. It kept those it started with, and their Content-Security-Policy refused the scripts of the new pages until it was started again.

`fyrqo dev` of a static site no longer says how much of the app stays JavaScript on the compiled servers: a static host runs none.

Tests with `fyrqo/test/dom` keep the timers of the runtime. A server started in the same process, such as Miniflare's, stopped with `.unref is not a function`.

`fyrqo <command> --help` tells of that command and the options it reads. It printed the help of all of them.

The build warns when a font of `og.fonts` is a variable one. Preview pictures show it in one weight, whatever the card asks for.

The static build reads `public/_redirects`. It warns about a rule that leads to an address without a file, and about one for the address of a page: Cloudflare Pages never shows that page, and Netlify never follows that rule.
