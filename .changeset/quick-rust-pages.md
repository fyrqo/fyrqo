---
'fyrqo': minor
---

Pages take the Rust server about 40% less CPU time. Measured with a page of 50 rows and 64 connections: 63% more requests per second on one processor and 69% more on four, with a 99th percentile lower by more than a third. The rows of a list, the sides of a condition and the parts of a template are written straight into the page, not made as texts of their own first. A loop reads the items where the list has them. Texts of up to 22 bytes and the names of an object's fields need no memory of their own, and whole numbers and prices become text in a shorter way, with the same digits as `String(n)` in JavaScript.

Changes (Rust): a CPU profile (`/_fyrqo/profile?cpu`) counts the time in the system's C library, such as `malloc`, `memcpy` and calls of the kernel. It left these samples out, so every other share looked too large. They show under the name of the function, without its callers, on a thread named `all threads`.

In code of your own on the crate `fyrqo`: `Value::Html` holds an `Arc<str>`, and `Key` is a type of its own instead of an enum (`Key::fixed("name")`, or `"name".into()`).
