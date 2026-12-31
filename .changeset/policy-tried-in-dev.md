---
"fyrqo": minor
---

`fyrqo dev` tries the Content-Security-Policy of your build. It sends the policy as `Content-Security-Policy-Report-Only`, so nothing is blocked, and says what the build would refuse: HTML from a string, `eval` and inline scripts in the error overlay with the line of your source, an address that no directive names in the console. Before, a page could work in development and lose its drawings in the build. `fyrqo build` names the lines of browser code that write HTML from a plain string when the policy asks for Trusted Types.

Changes (Build): `fyrqo dev` sends `Content-Security-Policy-Report-Only` when `csp` has a plain value.

**What to do:** nothing. `csp: { preview: true, production: true }` sends no policy in dev, as before.
