---
'fyrqo': patch
---

Release the renderer and image buffers after each link preview or SVG icon, including failed renders. This reduces peak memory during large static builds and preserves the generated PNGs.
