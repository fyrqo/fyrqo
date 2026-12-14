---
'fyrqo': minor
---

The Dockerfile `rustAdapter()` writes runs the binary as a non-root user, `65532:65532` (distroless's `nonroot`, as
numbers so Kubernetes' `runAsNonRoot` can check it); `rustAdapter({ docker: { user } })` sets another (RFC 0018).
New guides: Containers & Kubernetes (Dockerfiles for Bun, Node and Rust, probes, graceful shutdown timing, a tested
manifest, what several replicas share), Air-gapped installs, and the support policy, with `SECURITY.md`'s response
targets: acknowledgement in 2 business days, a fix or mitigation for critical issues in 7 days.
