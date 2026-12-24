---
"fyrqo": patch
---

Changes (Pages): with client navigation, a page whose `Content-Security-Policy` has `sandbox` is always loaded by the browser, which keeps it apart from your app. It is never put into the page that is open, whatever its HTML says.

**What to do:** give HTML that visitors wrote such a policy, or an origin of its own. The storage guide shows both ("Files from visitors").
