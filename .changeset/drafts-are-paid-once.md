---
"fyrqo": patch
---

Changes (Languages): one invalid answer of a translation provider no longer blocks its language. `fyrqo i18n translate` threw the whole batch away, ended there, and paid for the same batch at every run, also in the background (`i18n.ai.dev`) and with `--queued`. Now it saves each valid answer, asks again for the refused messages only (at most `i18n.ai.retries` times, and no longer than it helps), goes on, names what is left at the end and exits with 1. `fyrqo i18n import` and `pull` stage the valid texts of a file in the same way. An answer with more or fewer texts than its request is refused in the same way, and asked for again in requests of half the size. The dev server does not ask again for such a message until its text or the configuration changes.

Changes (Languages): drafts are saved though the catalog changed while the provider worked. Each save of a source file moves references in it, and so `fyrqo dev` refused answers that were paid for, and sent the same messages again. A translation that a person wrote meanwhile stays.
