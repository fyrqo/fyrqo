---
"fyrqo": patch
---

Pages with islands are ready sooner. Since 0.23.0 an island that starts tells which branch of a condition the server sent. For that it parsed the HTML of many templates it did not need, and of every icon that was there already. Now it parses what it shows, and an icon that is the same stays as it is without that. On a page of a documentation site with 40 icons, a slow processor was blocked for 140 ms with 0.23.0, and for 75 ms now.

The code of an island and the start of each island are tasks of their own now. A click, typing and the next frame no longer wait for all of them together.

Changes (Pages): the loader in pages with islands, the inline `<script type="module"…>` that wakes each `fyrqo-island`, gives the browser a turn before each start (`setTimeout`). It grows from 1.46 to 1.48 KB (Brotli).

Changes (Pages): an app with islands or client navigation loads other `client code`, `at most 0.3 KB more` with Brotli.
