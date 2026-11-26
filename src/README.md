# MetaFlow

AI metadata overlays for Copilot instructions, prompts, skills, and agents.

## Features

- **Overlay Resolution**: Combine multiple repositories and enabled capabilities (instructions, prompts, skills, agents) into one effective workspace configuration.
- **Synchronization with Provenance**: Write files to `.github/` with machine-readable provenance headers for traceability.
- **Profile Management**: Switch between profiles to select complete capability sets.
- **Capability Management**: Toggle individual capabilities on/off, bulk-toggle folder branches in tree mode, browse artifact contents under each layer, and work across multiple repositories.
- **Capability Details Webview**: Open a reusable capability-details panel that shows metadata, warnings, artifact inventory, and rendered `README.md` descriptor content, with legacy `CAPABILITY.md` compatibility.
- **Native VS Code AI Contributions**: The built-in MetaFlow capability is also exposed through a chat participant, participant slash commands, custom agents, skills, instructions, prompt files, and language-model tools without writing those registrations into workspace settings.
- **Drift Detection**: Detect locally-edited synchronized files; protect from overwrite.
- **Settings Injection**: Configure Copilot alternate-path settings for settings-backed artifacts.
- **TreeView UI**: Visual tree views for config summary, profiles, capabilities, warnings, and effective files.

## Recommended mode (automatic)

MetaFlow works best in automatic mode, which is the default.

- Set up `.metaflow/config.jsonc` once.
- Save config changes.
- MetaFlow refreshes and applies automatically.

Use command palette actions for diagnostics and explicit control, not as the primary day-to-day workflow.

## Installation

Install from VSIX:

```powershell
powershell -File ./scripts/install-vsix.ps1 -VsixPath ../<metaflow-release>.vsix -Cli code
```

Install the newest locally packaged VSIX automatically:

```powershell
powershell -File ./scripts/install-latest-vsix.ps1 -WorkspaceRoot .. -Cli code -AllProfiles

# Install into stable and insiders across all local profiles
powershell -File ./scripts/install-latest-vsix.ps1 -WorkspaceRoot .. -Cli code,code-insiders -AllProfiles
```

Direct CLI fallback:

```bash
code --install-extension <metaflow-release>.vsix --force
```

If VS Code shows "Please restart VS Code before reinstalling ...", close all VS Code windows and run:

```powershell
Stop-Process -Name "CodeSetup-*" -ErrorAction SilentlyContinue
```

Then retry the script command above.

## Configuration

Create `.metaflow/config.jsonc` in your workspace root (or run `MetaFlow: Initialize Configuration`):

```jsonc
{
    "compatibilityVersion": 6,
    "metadataRepos": [
        {
            "id": "primary",
            "name": "primary",
            "localPath": "../my-ai-metadata", // path to metadata repo clone
            "enabled": true,
            "capabilities": [
                { "path": "company/core", "enabled": true },
                { "path": "standards/sdlc", "enabled": false },
            ],
        },
    ],
    "profiles": {
        "default": {
            "enabledCapabilities": ["primary:company/core", "primary:standards/sdlc"],
        },
        "lean": { "enabledCapabilities": ["primary:company/core"] },
    },
    "activeProfile": "default",
    "injection": {
        "instructions": "plugin",
        "prompts": "settings",
        "skills": "plugin",
        "agents": "plugin",
    },
    "agentPlugins": {
        "targetVersion": "1.0.0",
        "disposition": "prefer-standard",
    },
    "targets": {
        "pi": { "enabled": true },
    },
}
```

Repository `localPath` values are resolved from the workspace root. MetaFlow-generated
configuration prefers portable relative paths, including sibling paths such as
`../my-ai-metadata`; absolute paths remain supported and are retained when the workspace
and repository do not share a compatible filesystem root, such as different Windows drives
or UNC shares.

Supported injection modes are:

- `settings`: inject alternate-path settings such as `chat.instructionsFilesLocations`
- `synchronize`: materialize files into the workspace `.github` directory
- `plugin`: inject capability roots into `chat.pluginLocations` for local Copilot plugin discovery

> **Deprecated: Local-harness prompt files and chat participant.** `.prompt.md` files, including the built-in prompts, run only in the deprecated Local harness. The `@metaflow` participant and its slash commands are not supported in the Copilot harness. Use the contributed skills, custom agents, and available tools for Copilot workflows; their behavior is not necessarily identical. Existing Local functionality remains available during the transition.

`plugin` mode is now the default for `instructions`, `skills`, `agents`, and Copilot hook artifacts. Legacy packages use root `hooks.json` (and may keep an OpenPlugin `hooks/hooks.json` compatibility file); a strict Agent Plugins v1 package is selected by its canonical root `$schema` and uses `com.github.copilot/hooks/hooks.json`. Prompts from ordinary metadata repositories still need `settings` or `synchronize`; the built-in MetaFlow prompts are contributed natively by the extension and are excluded from settings injection. Legacy `hooks.preApply` and `hooks.postApply` remain settings-backed script paths because they are not Copilot plugin event definitions.

`agentPlugins.disposition` is a separate repository policy. `compatibility` (the default) preserves legacy Copilot authoring; `prefer-standard` prefers new lossless Skills, MCP, and strict-v1 package scaffolds without diagnostics; `audit-standard` adds advisory conformance diagnostics, using error severity for invalid strict-v1 packages/components and warning severity for portability or migration findings. Existing metadata is not converted automatically, and migration requires explicit keep, add-alongside, or replace-with-disclosed-loss decisions. Use `MetaFlow: Set Agent Plugins v1 Disposition` to update this config value. See [Agent Plugins v1 conformance disposition](../docs/agent-plugins-conformance.md) for the complete behavior and scoring model.

The optional Pi target is separate from injection mode. When `targets.pi.enabled` is true, Refresh and Preview plan one deterministic skills-only Agent Plugins 1.0 package per active source plugin without writing it. Apply reconciles the managed roots at `.pi/plugins/<original-plugin-name>`; Status reports pending changes or ownership conflicts; Clean removes only verified roots recorded in the separate `.metaflow/pi-target-state.json` ledger. Existing auto-apply policy governs this target. See [Pi Agent Plugins v1 target](../docs/pi-agent-plugins-v1.md) for prerequisites and safety boundaries.

> **Known limitation (plugin-mode host discovery).** MetaFlow registers enabled capability roots in `chat.pluginLocations` and records enablement intent, but final visibility of a repo-local capability still depends on the GitHub Copilot host's own plugin discovery and enablement lifecycle. Enabling a capability in MetaFlow expresses _desired_ state; if the host has not discovered or installed a repo-local plugin root, the capability may not surface even though MetaFlow shows it as enabled. Prompts delivered via `settings` can appear independently, which can make a partially visible capability look like a discovery failure. Converging MetaFlow's plugin activation with the host-native plugin lifecycle is tracked as follow-up work.

The built-in MetaFlow capability also uses VS Code extension contribution points for native discovery. In Local sessions, invoke the deprecated `@metaflow` participant and choose `/review`, `/author`, or `/diagnose`. Use the contributed agents and skills in Copilot sessions; built-in prompt files are Local-only. These built-in registrations are not written to `.metaflow/config.jsonc`, `chat.*` settings, or the workspace's Copilot plugin enablement file. MetaFlow continues to own the repository and layer model, capability enablement, provenance, precedence, and governance state; the capability-details webview shows the native registrations alongside that state.

`MetaFlow: Initialize Configuration` seeds `compatibilityVersion` to the current released config contract, seeds `primary` as enabled, and leaves discovered capabilities disabled so capability activation is opt-in.

After initialization succeeds, MetaFlow automatically enables the built-in MetaFlow capability and refreshes once so bundled native guidance is active immediately. `MetaFlow: Initialize MetaFlow Capability` does the same thing later without asking for a delivery mode. Use the built-in repo and layer checkboxes to control native contribution visibility. The `metaflow.aiMetadataAutoApplyMode` setting is a boolean convenience checkbox for enabling or removing the extension-owned built-in capability; it does not synchronize the bundled metadata into workspace `.github` files.

`MetaFlow: Add Repository Source` also recognizes local metadata authoring workflows:

- existing local git repositories are treated as local git-backed metadata repos immediately, even before a remote URL is configured
- if the selected directory is not a git repository yet, MetaFlow offers to initialize it with `git init` plus an empty initial commit
- update checks and pull actions stay limited to repositories that also have a configured remote URL

For new package authoring, create a root `README.md` as ordinary human-facing Markdown. Put package name, description, version, license, hosts, and component paths in the adjacent `plugin.json`; keep operational behavior in component files. Use `MetaFlow: Create README Descriptor` to seed the package-root documentation.

Legacy preview configs that still use `metadataRepo`, `layers`, or flat `layerSources` are accepted during the pre-release window. Released configs authored against an older compatibility version are also upgraded automatically. On load/open, MetaFlow rewrites stale configs to the current contract, persists the current `compatibilityVersion`, and shows a migration notice.

If enabled capabilities surface the same effective relative path, MetaFlow reports a warning in the Capabilities view, `Preview`, `Status`, and the apply summary. Apply remains non-blocking and uses the later-wins result selected by the engine.

### Capability units and organizational containers

A capability unit is a folder that contains both a `.github/` subdirectory with capability metadata and a package-root `README.md` documentation file. Agent-plugin packages also contain `plugin.json`, which owns their runtime identity and metadata. A configured package may still use `CAPABILITY.md` as a legacy fallback when README is absent.

An organizational container only groups related descendant capabilities and has no `.github/` subdirectory of its own. It does not require a package descriptor; it may include an ordinary `README.md` when human-oriented discovery or navigation would help.

- README front matter is optional and is not a MetaFlow identity contract.
- The Markdown body is free-form; recommended topics do not become required headings.
- Plugin name, description, runtime, marketplace, and host metadata remain in `plugin.json` and its owning files.

Classify each folder independently at every nesting level: descendant capabilities do not make their parent a capability unit. Capability-unit metadata is shown in `metaflow status`, in the Capabilities/Effective Files views, and in the capability details webview.

### Capabilities tree branch toggles

The Capabilities view uses hierarchical mode by default. When the view is in tree mode, folder rows expose checkboxes for branch-wide enable or disable operations.

- Checking a folder enables every descendant capability under that path prefix.
- Unchecking a folder disables every descendant capability under that path prefix.
- A folder checkbox is shown as checked only when every descendant capability is enabled.
- Mixed and fully disabled branches both render as unchecked, with the tooltip and description showing the enabled ratio for mixed branches.
- Concrete capability rows remain checkbox-driven; artifact-type rows are browse-only.

Artifact-type rows such as `instructions`, `prompts`, `agents`, and `skills` can also expand when the selected layer contains metadata under that class.

- Artifact-type rows do not expose enablement checkboxes; capability activation is atomic.
- Nested folders and files under an artifact type are browse-only and do not expose checkboxes.
- Browse rows prefer frontmatter or manifest display names when available.
- Browse tooltips retain the canonical artifact path and description so friendly labels do not hide the internal identifier.

### Optional `METAFLOW.md` per repository root

Metadata repository roots may include `METAFLOW.md` to provide repository-level metadata consumed by MetaFlow tooltips.

```md
---
name: Primary
description: Shared repository-level metadata for this workspace.
---
```

- `name` and `description` are optional.
- The manifest is distinct from the repository `README.md`.
- Repository metadata is currently surfaced in repository tooltips.

## Commands

| Command                                                 | Description                                                                                                                | Keybinding     |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `MetaFlow: Refresh`                                     | Reload config and re-resolve overlay                                                                                       | `Ctrl+Shift+R` |
| `MetaFlow: Preview`                                     | Show pending changes in output channel                                                                                     |                |
| `MetaFlow: Apply`                                       | Synchronize files and reconcile explicitly enabled project targets                                                         |                |
| `MetaFlow: Clean`                                       | Remove verified synchronized files and managed project targets                                                             |                |
| `MetaFlow: Status`                                      | Show current status in output channel                                                                                      |                |
| `MetaFlow: Switch Profile`                              | Select active profile                                                                                                      |                |
| `MetaFlow: Set Agent Plugins v1 Disposition`            | Choose compatibility, standard-first, or standard-audit behavior and persist it in repository config                       |                |
| `MetaFlow: Toggle Capability`                           | Enable/disable a capability                                                                                                |                |
| `Select All`                                            | Enable all descendant capabilities for the selected folder branch from the Capabilities view context menu                  |                |
| `Deselect All`                                          | Disable all descendant capabilities for the selected folder branch from the Capabilities view context menu                 |                |
| `MetaFlow: Rescan Repository`                           | Force runtime discovery rescan for the selected metadata repo row                                                          |                |
| `MetaFlow: Check Repository Updates`                    | Fetch and compute upstream ahead/behind status for git-backed metadata repos                                               |                |
| `MetaFlow: Pull Repository Updates`                     | Run `git pull --ff-only` for a selected git-backed metadata repo                                                           |                |
| `MetaFlow: Initialize MetaFlow Capability`              | Enable the built-in MetaFlow capability with plugin-first defaults persisted in workspace state                            |                |
| `MetaFlow: Remove MetaFlow Capability`                  | Disable built-in capability mode or remove tracked synchronized `.github` capability files                                 |                |
| `MetaFlow: Open Config File`                            | Open `.metaflow/config.jsonc` in editor                                                                                    |                |
| `MetaFlow: View Capability Details`                     | Open or reuse the capability details webview for the selected capability layer                                             |                |
| `MetaFlow: Create README Descriptor`                    | Create a package-root `README.md` descriptor with the portable front matter contract                                       |                |
| `MetaFlow: Maintain Plugin Manifest (plugin.json)`      | Backfill or repair managed plugin manifest fields for one capability                                                       |                |
| `MetaFlow: Maintain All Plugin Manifests (plugin.json)` | Backfill or repair managed plugin manifest fields for every capability in a repository                                     |                |
| `MetaFlow: Initialize Configuration`                    | Scaffold new `.metaflow/config.jsonc` and automatically enable the built-in MetaFlow capability with plugin-first defaults |                |
| `MetaFlow: Promote`                                     | Detect drifted files for upstream promotion                                                                                |                |

## Settings

| Setting                             | Default | Description                                                                                                                                                                  |
| ----------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `metaflow.enabled`                  | `true`  | Enable/disable the extension                                                                                                                                                 |
| `metaflow.autoApply`                | `true`  | Auto-apply on config change (recommended)                                                                                                                                    |
| `metaflow.autoAcceptRefreshUpdates` | `false` | Skip refresh-time confirmation prompts and persist discovered config or built-in capability repair updates automatically; can also be enabled from the refresh prompt itself |
| `metaflow.aiMetadataAutoApplyMode`  | `false` | Enable the built-in MetaFlow AI metadata capability through extension contributions; unchecking removes the built-in capability and MetaFlow-managed synchronized files      |
| `metaflow.logLevel`                 | `info`  | Log verbosity (debug/info/warn/error)                                                                                                                                        |
| `metaflow.repoUpdateCheckInterval`  | `daily` | Background cadence for checking git-backed metadata repos for upstream updates (`hourly`, `daily`, `weekly`, `monthly`)                                                      |

See [MetaFlow and the GitHub Copilot harness](../docs/copilot-harness.md) for repository delivery, plugin installation, and migration from Local.

## Managed State

MetaFlow persists local operational state in `.metaflow/state.json`.

- Synchronized file tracking, hashes, and provenance state are stored there for drift detection and clean/apply workflows.
- Capabilities view layout is persisted there and defaults to hierarchical `tree` mode.
- Effective Files view layout is persisted there and defaults to flat `unified` mode.
- These layout preferences are not stored in VS Code settings.

### Copilot settings injected by `MetaFlow: Apply`

- `chat.instructionsFilesLocations`
- `chat.promptFilesLocations`
- `chat.agentFilesLocations`
- `chat.agentSkillsLocations`
- `chat.hookFilesLocations` (file-based hook entries from `hooks.preApply` / `hooks.postApply`)

`MetaFlow: Clean` removes the above injected keys from workspace settings.

## Architecture

The extension uses a pure TypeScript engine (no VS Code imports) for overlay resolution, enabling fast unit testing. The engine modules live in the workspace package at `packages/engine/src/engine/` and handle:

- Capability resolution and file-map building
- Profile capability selection
- Artifact classification (settings vs synchronized files)
- Provenance header generation and drift detection
- Synchronization with state tracking

VS Code integration (commands, views, diagnostics) wraps the engine in `src/src/commands/` and `src/src/views/`.

## Development

```powershell
cd src
npm install
npm run compile
npm run test:unit    # unit tests
npm run gate:integration # integration tests (Extension Host)
npm run lint
```

### Lint monitoring (non-blocking warnings)

Warnings are intentionally non-failing, but still monitored:

- `npm run lint` — runs ESLint; warnings are allowed.
- `npm run lint:monitor` — writes JSON report to `.eslint-report.json`.
- `npm run lint:summary` — prints totals and top warning rule IDs.
- `npm run lint:monitor:summary` — monitor + summary in one command.

Example summary output:

`[lint-summary] files=28 errors=0 warnings=5`

`[lint-summary] top-warning-rules=@typescript-eslint/naming-convention:5`

### VS Code tasks

From **Terminal → Run Task**:

- `MetaFlow: Lint Extension`
- `MetaFlow: Compile Extension (TS)`
- `MetaFlow: Test Extension Unit`
- `MetaFlow: Build Extension`

The lint monitor and summary helpers are available as npm scripts rather than workspace tasks. Run `npm run lint:monitor`, `npm run lint:summary`, or `npm run lint:monitor:summary` from `src/` when you need those reports.

## GitHub CI and Release

This repository uses GitHub Actions to validate and publish the extension:

- `.github/workflows/ci.yml` runs `npm run gate:quick` (build + lint + unit tests) plus `npm run gate:integration` under headless `xvfb-run` on PRs and pushes.
- `.github/workflows/release.yml` packages and publishes on `v*` tags, and can also be triggered manually.

### Publishing secrets

Set these repository secrets before publishing:

- `VSCE_PAT` — VS Code Marketplace Personal Access Token
- `OVSX_PAT` — Open VSX token

If one secret is missing, the workflow skips publishing to that marketplace and continues with any remaining configured target.

## License

MIT
