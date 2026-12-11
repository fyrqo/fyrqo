---
'fyrqo': patch
---

A streamed page (`<Suspense>`) without an island no longer sends the island loader. On both runtimes it was sent with the first bytes of every streamed page, about 1 KB compressed, whether or not anything on the page needed it. It is now sent once, right after the first HTML that holds an island: with the shell when the shell has one, or with the first streamed region that brings one.
