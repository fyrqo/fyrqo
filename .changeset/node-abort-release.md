---
'fyrqo': patch
---

The Node server lets go of a streamed page as soon as the visitor leaves. It used to keep the render and its brotli
compressor until the process ended (about 200 KB each) when the visitor left while the page waited for its next part.
