---
"fyrqo": patch
---

Changes (Build): a prerendered page reads the address of the site in its `url` when the config names it: `i18n.site`, else `og.site`, on every adapter and both runtimes. It was always `http://localhost`, so a canonical link or a link to share made from `url` pointed there on the live site. For static sites `staticAdapter({ origin })` still comes first, and now also counts for the Rust runtime. Without such a setting nothing changes, but the build warns and names the pages whose links or tags hold `http://localhost`. An address without its protocol (`acme.dev`) ends the build with a message that says so.

**What to do:** when the warning appears, set one of them, or write the address of your site in the page. Write `https://` before the address in `i18n.site`, `og.site` or `origin` where it is missing.
