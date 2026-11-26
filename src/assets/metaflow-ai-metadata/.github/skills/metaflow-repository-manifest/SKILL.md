---
name: metaflow-repository-manifest
description: Create or review a METAFLOW.md repository manifest from explicit repository name, description, and optional body inputs.
---

# MetaFlow Repository Manifest

Use this skill to replace the Local `create-repo-manifest` prompt in Copilot
app, CLI, and supported IDE agent sessions. It creates or reviews the
repository-root `METAFLOW.md` descriptor for a MetaFlow metadata repository.

## Required information

Collect only missing information:

1. A short, title-cased repository name (two to five words).
2. A one-sentence declarative description of the repository content.
3. Optional body content such as ownership or structure notes.

The Local prompt's path input UI and selected `ask` agent are not available in
a skill. Confirm the intended repository root in the user's request or current
workspace before writing.

## Manifest contract

Write `METAFLOW.md` at the metadata repository root, not under a capability or
`.github/` directory:

```markdown
---
name: <name>
description: <description>
---

# <name>

<optional body>
```

Do not use `primary` as the name. Keep configuration details out of the
description and do not overwrite an existing descriptor without first showing
the material differences and receiving confirmation.

## Validation

Confirm the resulting file is at the intended repository root, has both
frontmatter keys, has a one-sentence description, and does not claim that a
manifest alone activates a plugin or a synchronized layer.
