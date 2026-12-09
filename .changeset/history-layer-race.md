---
'@fyrqo/dom': patch
---

An overlay opened while another one closes (a menu item that opens a confirm dialog) stays open. The closing menu stepped back over its history entry, the step arrived after the dialog had pushed its own, and the router took it for the back button and closed the dialog.
