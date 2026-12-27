---
'fyrqo': patch
---

`css.missing` sees styles that only another service loads. The build of one service was silent when a shared component had its rules only in a stylesheet of the other one. It now names the class, the stylesheet, the component, the page and the service, also without `css.split`.
