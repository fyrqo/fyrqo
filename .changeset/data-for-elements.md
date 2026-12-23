---
"fyrqo": patch
---

Changes (Pages): an array or an object on a custom element outside an island is in the HTML as JSON text, which elements built with Lit read: `<shop-chart labels={data.months} />` shows its data without an island. Before, the value was dropped without a word.

**What to do:** look at the custom elements outside your islands that get an object. Everyone can read it in the page now, so pass only the fields that the element shows.

Changes (Pages): in an island, an array or an object for an attribute with a dash sets the property of a custom element: `page-sizes={[10, 20]}` sets `pageSizes`, also from `{...props}`. Before, the element did not notice it.
