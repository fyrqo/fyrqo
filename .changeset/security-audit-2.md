---
'fyrqo': patch
---

Fixes from a security review, in the TS and Rust runtimes alike:

- Request bodies: a `"__proto__"` key no longer becomes the prototype of the validated object (`route()` bodies, realtime contracts), so it can't supply values for optional fields. It stays an ordinary key, as in Rust.
- `{...props}` leaves out `onclick: "…"`-style keys and names no attribute can have, on the server and in the browser, so props from data can't add script or break out of the tag.
- `revalidatePath('/blog')` now drops a translated page's cached copies in every locale (`/blog`, `/es/blog`, `?lang=es`); with `i18n` it dropped none.
- Rust: `fmt.date` and `toTime` treat a time zone with a non-ASCII character as an invalid date instead of panicking.
