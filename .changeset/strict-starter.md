---
'fyrqo': patch
'create-fyrqo': patch
---

Keep the template's strict security headers when generating a config with `bun create fyrqo` or `fyrqo init`. Existing configs stay unchanged. Apps generated with 0.14.0 or create-fyrqo 0.9.0 should check their plugins against the security guide.
