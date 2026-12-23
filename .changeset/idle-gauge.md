---
"fyrqo": patch
---

An idle server has no requests in flight.

Changes (Servers): `fyrqo_requests_in_flight` leaves out the scrape that reads it. An idle server said 1, and a busy one said one more than it had.
