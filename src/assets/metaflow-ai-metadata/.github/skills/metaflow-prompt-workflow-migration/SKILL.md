---
name: metaflow-prompt-workflow-migration
description: Plan a reviewable, non-destructive migration of Local prompt-file workflows to Copilot-harness skills while preserving originals and disclosing lost semantics.
user-invocable: true
disable-model-invocation: true
---

# MetaFlow Prompt Workflow Migration

Use this skill when a repository or MetaFlow capability needs to move Local-only
`.github/prompts/*.prompt.md` workflows to skills that work in Copilot app, CLI,
and supported IDE agent sessions. Run it explicitly as
`/metaflow-prompt-workflow-migration`; it produces a plan and does not modify,
delete, rename, or disable a prompt file.

## Input and scope

Ask for or infer the repository/capability root to inspect. If the user gives a
subset of prompts, keep the inventory limited to that subset. Treat existing
prompt files as compatibility entry points unless the user separately authorizes
their retirement.

## Workflow

1. Inventory every selected `*.prompt.md` under `.github/prompts/`, including
   its frontmatter, body, referenced files, and input variables.
2. For each prompt, identify the closest existing skill before proposing a new
   one. Prefer these built-in equivalents where they match the workflow:

   | Local prompt workflow | Harness skill |
   | --- | --- |
   | `metaflow-reconcile-ai-metadata` | `metaflow-linked-metadata-reconciliation` |
   | `metaflow-review-layer` | `metaflow-capability-review` |
   | `review-metadata-authoring-capability` | `metaflow-metadata-authoring-refresh` |
   | `create-repo-manifest` | `metaflow-repository-manifest` |
   | `create-agents-md` | `metaflow-agents-guide` |

3. Compare source and proposed replacement semantically. Explicitly record all
   prompt frontmatter that skills cannot preserve identically: `agent`, `model`,
   `tools`, `argument-hint`, input variables, and relative `#file` or prompt
   references. Do not imply that an equivalent skill grants the same tools,
   model, agent selection, picker behavior, or variable UI.
4. Label each proposal `lossless`, `lossy`, or `no-equivalent`. A skill is
   `lossy` whenever it requires the user to state an input in chat, changes an
   explicit prompt invocation into a skill invocation, or depends on a host
   capability that the prompt selected directly.
5. For each `lossy` or `no-equivalent` proposal, specify the fallback: retain
   the Local prompt, create a dedicated custom agent/command, or require an
   explicit user decision. Do not silently replace or remove the source prompt.
6. Verify delivery separately from content: a skill is usable only after the
   active host discovers it from a supported project, user, or installed-plugin
   location. In a fresh Copilot CLI session run `/skills list` and
   `/skills info <name>`; in the Copilot app or VS Code, confirm the skill is
   visible/invocable and invoke it explicitly by name. Record the host and
   result instead of extrapolating one host's success to another.

## Output contract

Return findings by importance, then a table with:

| Source prompt | Proposed skill or alternative | Semantics status | Lost or changed semantics | Transition action |
| --- | --- | --- | --- | --- |

Finish with:

- the exact source prompts retained;
- any required user decisions before retirement or replacement;
- the validation commands or live-session scenarios run, with unverified hosts
  clearly marked.
