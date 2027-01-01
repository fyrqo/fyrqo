# RFC 0060: Drafts by a coding agent

- Start date: 2027-01-01
- Author(s): axxra
- Status: implemented (2027-01-01)

## Summary

`i18n.ai.provider: { agent: 'codex' }` or `{ agent: 'claude' }` has the coding agent that a person is signed in to
draft the translations of catalogs. No script, no key.

## Motivation

`provider: { command }` can run anything, so each app that used an agent wrote the same script: the prompt, the form of
the answer, the options that keep the agent from working on the project.

## Design

- `fyrqo i18n translate` starts the agent's own command for each batch, in an empty folder that is removed afterwards.
  It may not write, has no tools where its command allows that, and gets no path of the project.
- It gets the texts, contexts, notes, plural forms, glossary and `instructions`, and answers in the form of a JSON Schema.
- Its answers pass the checks of every provider: tags, slots, plural forms and fixed terms. They are drafts until a
  person approves them.
- `model` names one of the agent's models. `timeoutMs` is five minutes unless it is set.
- A build never starts an agent.

## Drawbacks

Options of these commands can change. A failure is told as that of any provider, and `command` remains.

## Alternatives

- The services' own APIs: a key and a bill of their own, for people who pay for an agent already.
- Only a recipe in the guide: every app keeps a copy of it, which grows old.
