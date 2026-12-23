---
"fyrqo": patch
---

`fyrqo config show` and `fyrqo config diff` tell the whole of what an app has.

Changes (Build): `fyrqo config show` lists the built-in plugins, and says that the project set their options. It called them defaults of the framework. Folders, names, languages and widths of images are shown as they are. `fyrqo config diff` compares the real values: where two apps have different ones that may be private, such as their security headers, it prints `differs`. Before, it left such a pair out.
