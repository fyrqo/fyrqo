---
'fyrqo': minor
---

Set `app.islands.lifecycle: true` for a typed `fyrqo:island-state` event and `data-fyrqo-state` snapshot as each island waits, loads, mounts or fails. The default loader omits reporting. Reconnecting an island discards stale work from its previous connection.

Choose `css.split: 'layout'` to reuse layout styles across pages with different CSS. Both runtimes apply shared, layout and leaf sheets in order. This mode defaults to `css.shared: 1`. Existing boolean settings keep their behavior. The detailed build report lists the emitted stylesheets and the CSS budget includes every sheet on a route. Client navigation discards superseded styles and waits for links with the correct media and integrity attributes.
