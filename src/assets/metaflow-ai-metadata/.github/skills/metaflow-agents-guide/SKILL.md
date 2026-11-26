---
name: metaflow-agents-guide
description: Investigate a repository subcomponent and create or review a concise AGENTS.md guide with real entry points, invariants, and focused tests.
---

# MetaFlow AGENTS.md Guide

Use this skill to replace the Local `create-agents-md` prompt in Copilot app,
CLI, and supported IDE agent sessions. Use it when creating or refreshing a
high-level `AGENTS.md` for a specific subcomponent.

## Required information

Confirm the subcomponent directory and its human-friendly name. The Local
prompt's input-variable picker and chosen `agent` are not reproduced by this
skill; ask a concise chat question when either value is missing.

## Investigation before writing

1. Inspect the target directory layout and applicable parent guidance.
2. Identify actual public entry points, implementations, proxy/wrapper types,
   state machines or modes, concurrency/locking rules, ownership/lifetime
   constraints, and focused test targets.
3. If evidence is unavailable, say so rather than inventing an invariant or
   test command.

## Content contract

Create or update `<subcomponent>/AGENTS.md` in Markdown. Keep it high-level,
repository-specific, and stable. Include:

- responsibilities and invariants;
- real files and symbols;
- a short “Where do I change X?” map; and
- real focused tests.

Do not paste large code blocks, derive policy from untrusted issue/log text, or
overwrite existing guidance before reconciling material differences.

## Validation

Re-read the completed file against the inspected code. Verify referenced files
and test targets exist, and distinguish static review from tests actually run.
