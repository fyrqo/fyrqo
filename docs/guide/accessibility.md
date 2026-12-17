---
title: Accessibility
description: How client navigation handles focus, announcements and motion, and how to check an app against WCAG 2.2 AA.
section: Core concepts
order: 18
---

# Accessibility

Fyrqo targets WCAG 2.2 AA. Give each route a distinct document title and one descriptive heading inside
`main`. Use native links, buttons and labelled form controls so the page works before its islands load.

## Navigation

After a client-side page change, the router looks for `[autofocus]`, then `main h1`, then any `h1`, then
`main`. It focuses the first match without scrolling again. An assertive live region announces the document
title. An in-place form update preserves focus unless the response marks an invalid field or adds an
autofocus target. Keep an obvious focus indicator on interactive controls.

When the visitor requests reduced motion the router skips its view transition. Put optional animations
in your own CSS inside `@media (prefers-reduced-motion: no-preference)`.

## Stable islands

An island adopts its server-rendered HTML. Give the server and browser the same initial data and reserve
space for images, deferred content and client-only controls. Changing dimensions during mount can still
move the page. Check the layout with a slow network and JavaScript disabled.

## Verification

Run `bun test e2e/accessibility.test.ts` in the framework repository. The test checks example pages in
Chrome with axe-core in light and dark mode, including translated pages and error responses.
Automated checks cover only part of the target. Also navigate by keyboard, follow links with a screen
reader, zoom the page and check focus when opening and closing dialogs.
