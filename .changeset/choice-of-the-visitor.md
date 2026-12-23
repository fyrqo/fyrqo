---
"fyrqo": patch
---

Changes (Pages): what a visitor chose in a `<select value={…}>` stays when other options arrive. Before, the field went back to the `value` that was passed, if no `onChange` had taken the choice into your state. The choice holds until you pass another `value`.

**What to do:** nothing. To take a choice back yourself, change the `value`.
