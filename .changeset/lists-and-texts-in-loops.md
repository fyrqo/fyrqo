---
"fyrqo": patch
---

Loops over lists and texts are faster in a Rust build. A loop that reads a list by its index (`xs[i]`) needs a third of the time, 3.8 ns an item in place of 11.5 ns. `for…of` with a sum needs half, 2.7 ns in place of 5.5 ns. Counting the commas of a text with 20,000 letters takes 0.11 ms in place of 0.79 ms. An item is read where it is and not copied, a letter is compared without making texts, and a limit that the loop does not change is found out once.

In Bun such loops are still faster: a list needs less than 1 ns an item there.
