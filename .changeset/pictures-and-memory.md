---
"fyrqo": patch
---

Changes (Build): `fyrqo build` encodes no more pictures at once than the free memory holds, and says so when that is fewer than half of the CPU cores. In a container its limit counts. Before, a few photos straight from a camera could end the build without a message. A number that you set as `images.jobs` is used as it is.

Changes (Build): the smaller widths of a picture in `/_fyrqo/img/…` are made from a larger one that is done already, which takes a fifth less time for a photo of 24 megapixels. So each `file` is a few bytes larger or smaller, under a new name: the first build after the update encodes all pictures again.
