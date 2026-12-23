---
"fyrqo": patch
---

Changes (Build): `fyrqo build` encodes no more pictures at once than the free memory holds, and says so when that is fewer than half of the CPU cores. In a container its limit counts. Before, a few photos straight from a camera could end the build without a message. A number that you set as `images.jobs` is used as it is. `fyrqo dev` gives the memory of a large picture back when it is encoded: before, it kept up to 1.4 GB for each worker.

Small widths of a picture are made from a larger one that is done already, which takes a fifth less time for a photo of 24 megapixels. The first build after the update encodes all pictures again, under new names.
