---
"fyrqo": patch
---

Changes (Apps): Tauri on Android with the Rust runtime: a form, an action or an API call that sends data answers 501 and says
why. Android's WebView does not pass on the body of a request, so before, the route ran without the data and could
store an empty record. A build for Android prints it too. A form without fields looks the same and is refused as well.
Desktop and iOS are as before.

**What to do:** in an Android app, send data over a channel or to a server of your own.
