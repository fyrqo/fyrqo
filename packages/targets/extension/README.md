# @fyrqo/target-extension (planned, phase 3)

Build Chrome, Edge, Firefox and Safari Manifest V3 extensions from Fyrqo routes and islands.

**Plan**
- Popup, options, side panel and new-tab pages are prerendered routes (static HTML, CSP-safe: no inline scripts, so the island loader ships as a file).
- Background service worker and content scripts are bundled as separate entries; content scripts can mount islands into the host page inside a shadow root.
- Per-browser manifest generation (`browser_specific_settings` for Firefox, etc.), zip packaging for store upload.
- `fyrqo dev --target extension` rebuilds into an unpacked directory for live reloading.
