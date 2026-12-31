---
"fyrqo": patch
---

Content that is written out in quotes is in the element: `<p innerHTML="<b>1</b>" />` and `<p textContent="1 of 2" />` drew an empty element with an attribute of that name. Only the form with braces worked. Written-out HTML is now part of the page's template, so a policy with Trusted Types does not refuse it in an island either.
