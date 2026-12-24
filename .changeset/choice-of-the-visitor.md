---
"fyrqo": patch
---

Changes (Pages): what a visitor chose in a `<select value={…}>` stays when other options arrive. Before, the field went back to the `value` that was passed, if no `onChange` had taken the choice into your state. The choice holds until you pass another `value`, a handler sets the field itself, or the form is reset. Client code: 0.3 KB more (Brotli) in an island with a `<select value={…}>`.

**What to do:** if a field should go back to your `value` when other options come, keep the choice in a signal with `onChange` and set that signal.
