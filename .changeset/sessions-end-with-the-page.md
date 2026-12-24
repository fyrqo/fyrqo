---
"fyrqo": patch
---

Changes (API): a channel over WebTransport ends together with its page. When a visitor closed the tab, Chrome sometimes did not tell the server, so `leave` ran and `presence` forgot the visitor up to 30 seconds later. Now the client ends the session itself, behind the last messages of the page. A page that the Back button brings back connects again.
