---
"fyrqo": patch
---

With client navigation, the router goes by the address that the page has now, also when your app changed it (`history.replaceState`, a filter kept with `searchParam`). A form that is answered on such a page leaves the visitor where they were, goes to the field that is wrong and adds nothing to the history. Before, the page went to its top, and Back led to the same page once more.

A form can be sent from a page over plain `http` too, such as an app that a phone opens by the computer's network address. Before, nothing happened there.
