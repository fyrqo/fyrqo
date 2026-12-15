---
'fyrqo': minor
---

APIs get security schemes, versions and deprecation headers (RFC 0019), on both runtimes:

- `api.security` (OpenAPI Security Scheme objects), `api.defaultSecurity` and `route({ security })` fill the
  document's `securitySchemes` and `security`. `security` takes only declared names once `fyrqo sync` has run.
- No behaviour change: by default (`api.securityCheck: 'document'`) the schemes are documentation, and checking the
  credential stays the app's, in a guard or a `before` hook. `api: { securityCheck: 'enforce' }` opts in to a check
  on both runtimes: a request without the credential an operation needs gets a `401` problem with
  `WWW-Authenticate` before guards and hooks run.
- `credentials(hook)` from `fyrqo/client`: the typed client answers a `401` challenge with the credential, then sends
  it with that operation's calls. Only the `'enforce'` check's own `401` (problem type
  `tag:fyrqo.com,2026:missing-credential`) is sent again; an app's `401` is not.
- `api.version: { header: 'Api-Version' }` picks the `/v2/…` folder's endpoint by header; answers vary on it.
- `route({ deprecated: '2026-12-01', sunset: '2027-06-30' })` sends `Deprecation` (RFC 9745) and `Sunset`
  (RFC 8594), and the typed client warns once per operation outside production.
