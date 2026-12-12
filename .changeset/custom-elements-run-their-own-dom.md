---
'fyrqo': patch
---

Client navigation leaves a defined custom element as it is while the server sends the same markup for it, and replaces it with a new one when the markup changes. It used to make the element's attributes and children those the server sent, which stripped the roles, states, slots and tab stops a component library's element (`<pm-segmented>`, `<pm-tabs>`) sets on itself and its children: after a navigation to the same page, a Prismora segmented control lost its radios' roles and keyboard access.
