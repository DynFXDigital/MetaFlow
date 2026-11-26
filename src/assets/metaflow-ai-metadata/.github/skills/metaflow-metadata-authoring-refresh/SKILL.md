---
name: metaflow-metadata-authoring-refresh
description: Re-evaluate GitHub Copilot metadata-authoring guidance against its authoritative sources and propose or apply narrowly scoped corrections.
---

# MetaFlow Metadata Authoring Refresh

Use this skill to replace the Local `review-metadata-authoring-capability`
prompt in Copilot app, CLI, and supported IDE agent sessions. Use it when the
request is to check current GitHub Copilot or VS Code guidance for drift, not
for a general repository review.

## Inputs

Ask the user to state a target scope and whether the requested mode is
`propose` or `apply` when either is not clear. A prompt-file input widget and
its `agent`, `model`, or `tools` frontmatter are not reproduced by this skill;
the active host selects those capabilities.

## Workflow

1. Read the target capability contract, its metadata guidance, and its
   `References.md` source index before browsing.
2. Fetch only the authoritative URLs named by that source index, unless adding
   a source to the index is part of the requested scoped change.
3. Build a discrepancy inventory with file path, field or claim, current source
   evidence, local statement, and priority (`P1`, `P2`, `P3`, or `Defer`).
4. In `propose` mode, stop after a minimal reviewable patch plan. In `apply`
   mode, edit only the narrowest owning files, preserve compatibility guidance,
   and run focused validation.
5. Report host/documentation limitations explicitly. Do not represent an
   inaccessible source or unavailable web capability as verified.

## Output contract

Provide the review summary, sources checked, findings, proposed or applied
paths, validation evidence, and deferred items. Preserve deprecated-field
compatibility notes unless authoritative documentation contradicts them.
