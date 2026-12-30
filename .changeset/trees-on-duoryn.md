---
"fyrqo": patch
---

Changes (Languages): on Duoryn, an endpoint can answer with a tree, whose objects hold others of their own type: `interface Comment { id: number; replies: Comment[] }`. Such an endpoint was answered by JavaScript before. An app in which one type of tree was given where another was wanted stopped the whole Duoryn build with `Maximum call stack size exceeded`; that endpoint stays JavaScript now.
