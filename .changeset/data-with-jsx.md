---
"fyrqo": patch
---

Changes (Build): a constant with JSX in it, such as `const COLUMNS = [{ cell: (row) => <button onClick={…}>Remove</button> }]`, `const STEPS = [{ body: <p>First</p> }]` or an icon, builds again. Version 0.22.0 took each one with a capital letter for a component and stopped. A component that shows such a constant with an event handler is an island. The build still stops at a component that only a call or an object makes, such as `memo(() => …)`, and names it now.
