---
'fyrqo': minor
---

Three fixed values become options, in both runtimes: `realtime.maxQueuedBytes` (how many bytes of frames may wait for one client before it is disconnected, default 1 MiB), `i18n.crawlers` (the user agents never redirected by `Accept-Language`, replacing the built-in list) and `i18n.redirectStatus` (the status of the redirect to the detected locale, default 302).
