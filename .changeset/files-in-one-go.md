---
'fyrqo': patch
---

The Rust server looks for a static file and reads it in one step, where it took three, each on another thread and back. A small file costs half the CPU, and twice as many are served in a second.
