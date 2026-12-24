---
"fyrqo": patch
---

Changes (Pages): with client navigation, the focus goes to where the reader is, as without the router. After a link to a section (`/guide#install`) it is on that section. After Back or Forward it is on what had it when the page was left. Before, it went to the heading at the top, and the next press of Tab led back up there. A heading or a section that takes no focus by itself has a `tabindex` for as long as it has the focus. Before, a heading kept its `tabindex="-1"`.

**What to do:** if a section shows an outline then that you do not want, style `:focus-visible` in place of `:focus`.

An area that scrolls by itself, such as the middle of an app shell, stays where it was moved to: by a link to a section, for a field that is wrong, or by your own code in `afterNavigate`. Before, it went back a moment later when a custom element was in it.

Many small steps of a wheel no longer end in an error in Safari ("Attempt to use history.replaceState() more than 100 times per 10 seconds"). The place of the reader is written every 150 milliseconds at most.
