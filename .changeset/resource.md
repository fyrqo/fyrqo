---
'fyrqo': minor
---

`resource` takes a source (`resource(() => id.value, (id, { signal }) => …)`): a new value aborts the old request,
and so does disposal. Resources with one `key` share one entry and one request, bounded by `gcTime` and
`maxEntries`; `staleTime`, `keepPrevious`, `retry` and `refetchOn` (focus, reconnect, interval) are new options,
and `status` and `updatedAt` join `data`, `loading` and `error`. `invalidate(key | prefix | test)` marks entries
stale and fetches the ones in use. `mutation` runs a write with an optimistic update that is undone, on its own,
when the write fails, and invalidates keys when it works (RFC 0016). Existing calls behave as before.
