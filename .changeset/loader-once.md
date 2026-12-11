---
'fyrqo': patch
---

Client navigation no longer starts the islands a second time on a page whose host adds a script before Fyrqo's (Cloudflare's email decoder does, on pages with text shaped like an address). The island loader was run again, and every island already on the page was hydrated by a second owner: lists were drawn twice or more, and one click was handled more than once. A script that only moved is now kept, and the loader runs once per document. The same happened without a host's script when a visitor went from a page with islands to one without and back. Found by the GPT audit (Prismora finding D1, Fyrqo finding 46).
