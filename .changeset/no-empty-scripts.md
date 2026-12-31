---
"fyrqo": patch
---

A build no longer writes empty scripts. The bundler left one for each stylesheet that several islands import. No page asked for them, but they were deployed, and counted among the files of the report.
