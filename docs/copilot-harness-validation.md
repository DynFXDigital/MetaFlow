# Copilot harness validation

This runbook separates source delivery, deterministic Copilot discovery, and actual model use. A file existing in a checkout is not by itself proof that a client loaded it, and a client process or extension being installed is not proof that a session used the customization.

The fixture under `docs/fixtures/copilot-harness-validation` contains inert marker instructions, skills, and agents. It contains no hooks, MCP servers, shell commands, credentials, or network configuration.

## Supported discovery contract

GitHub documents conventional repository locations for `.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md`, `.github/skills/*/SKILL.md`, and `.github/agents/*.agent.md`. GitHub also documents checkout-relative `skillDirectories`, `agentDirectories`, `instructionDirectories`, and `hookDirectories` in `.github/copilot/settings.json`.

Repository directory settings have important boundaries:

- The settings file belongs at the declaring Git checkout root. Changing the process working directory to a nested folder does not turn that folder into a checkout root.
- The checkout root must be trusted. Trusting only a subdirectory does not authorize settings from its parent checkout.
- Configured paths must remain inside the checkout. Absolute paths, environment expansion, globs, and escapes outside the checkout are rejected.
- A directory setting adds a discovery location. It does not enable a disabled customization type, override managed policy, or grant general filesystem access.
- Conventional paths continue to work alongside configured directories. Applicable instructions may be combined; clients do not define a universal precedence order.

Authoritative references:

- [GitHub customization discovery locations](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/customization-locations)
- [GitHub repository instructions in an IDE](https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/customize-copilot/configure-custom-instructions/add-repository-instructions-in-your-ide)
- [GitHub Copilot CLI configuration and trust](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/configure-copilot-cli)
- [GitHub plugin and marketplace reference](https://docs.github.com/en/copilot/reference/plugin-and-marketplace-reference)
- [GitHub Copilot app customization](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app)
- [VS Code agent skills](https://code.visualstudio.com/docs/agent-customization/agent-skills)

## Deterministic fixture discovery

Run from the repository root in PowerShell. The fixture must be copied to its own temporary Git checkout; running Copilot with `-C` against the nested source fixture still leaves the enclosing MetaFlow worktree as the declaring checkout.

```powershell
$fixture = (Resolve-Path 'docs/fixtures/copilot-harness-validation').Path
$checkout = Join-Path $env:TEMP ("metaflow-copilot-fixture-" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
$copilotHome = Join-Path $env:TEMP ("metaflow-copilot-home-" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())

New-Item -ItemType Directory -Path $checkout, $copilotHome | Out-Null
Copy-Item -LiteralPath (Join-Path $fixture '.github') -Destination $checkout -Recurse
Copy-Item -LiteralPath (Join-Path $fixture 'custom') -Destination $checkout -Recurse
Copy-Item -LiteralPath (Join-Path $fixture 'target.md') -Destination $checkout
git -C $checkout init --quiet

$env:COPILOT_HOME = $copilotHome
copilot -C $checkout config --repo --list --json
copilot -C $checkout instruction list --json
copilot -C $checkout skill list --json
```

The first two discovery commands do not start a model or invoke tools. Without checkout-root trust, conventional sources should appear and the settings-routed sources should not.

For this inert, no-hook fixture only, the installed CLI documents `COPILOT_ALLOW_ALL=true` as a process trust mechanism. It also grants broad tool permission and is therefore inappropriate as a general project setting. Keep it process-local and remove it immediately after model-free discovery:

```powershell
try {
    $env:COPILOT_ALLOW_ALL = 'true'
    copilot -C $checkout instruction list --json
    copilot -C $checkout skill list --json
} finally {
    Remove-Item Env:COPILOT_ALLOW_ALL -ErrorAction SilentlyContinue
}
```

The trusted results should add `settings-route.instructions.md` and `mfv-settings-skill`. For ordinary use, prefer the interactive folder-trust prompt rather than this test-only environment flag.

## Bounded model smoke tests

Use the isolated checkout above. The agent definitions declare no tools. Built-in MCP servers and client telemetry are disabled for the smoke, and no update is attempted.

```powershell
try {
    $env:COPILOT_ALLOW_ALL = 'true'

    copilot -C $checkout --no-auto-update --disable-client-telemetry `
        --disable-builtin-mcps --available-tools --silent `
        --agent mfv-conventional-agent `
        -p 'Report your validation marker and no other text.'

    copilot -C $checkout --no-auto-update --disable-client-telemetry `
        --disable-builtin-mcps --available-tools --silent `
        --agent mfv-settings-agent `
        -p 'Report your validation marker and no other text.'

    copilot -C $checkout --no-auto-update --disable-client-telemetry `
        --disable-builtin-mcps --deny-tool='shell' --deny-tool='write' --silent `
        -p 'Inspect target.md using only a read-only file tool. Then report every MFV_ marker supplied by the active repository instructions for that file. Output only the markers, one per line. Do not modify anything.'
} finally {
    Remove-Item Env:COPILOT_ALLOW_ALL -ErrorAction SilentlyContinue
}
```

Expected markers are `MFV_CONVENTIONAL_AGENT`, `MFV_SETTINGS_AGENT`, `MFV_REPOSITORY_INSTRUCTION`, `MFV_CONVENTIONAL_INSTRUCTION`, and `MFV_SETTINGS_INSTRUCTION`.

## Checkout-local marketplace proof

This lane registers the repository's `.github/plugin/marketplace.json` and installs its plugin only into a temporary Copilot home. It does not publish, copy, or modify a normal user profile.

```powershell
$repo = (Resolve-Path '.').Path
$env:COPILOT_HOME = Join-Path $env:TEMP ("metaflow-copilot-plugin-home-" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
New-Item -ItemType Directory -Path $env:COPILOT_HOME | Out-Null

copilot plugin marketplace add $repo
copilot plugin marketplace list --json
copilot plugin install 'metaflow-ai-metadata@metaflow'
copilot plugin list --json
copilot skill list --json
```

The plugin record should report `name: "metaflow-ai-metadata"`, `marketplace: "metaflow"`, `enabled: true`, and `source: "live"`. The installed-from value should identify the checkout root. A live source means checkout edits affect the next session; it is development evidence, not publication evidence.

## MetaFlow-to-Copilot end-to-end proof

Build first if the CLI output is not current. The commands below copy the dedicated input fixture to a disposable checkout, apply the overlay, and then ask Copilot to discover and use the generated artifacts.

```powershell
$input = (Resolve-Path 'docs/fixtures/copilot-harness-validation/metaflow-delivery-input').Path
$delivery = Join-Path $env:TEMP ("metaflow-copilot-delivery-" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
$deliveryHome = Join-Path $env:TEMP ("metaflow-copilot-delivery-home-" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
$cli = (Resolve-Path 'packages/cli/out/src/cli.js').Path

New-Item -ItemType Directory -Path $delivery, $deliveryHome | Out-Null
$configDir = Join-Path $delivery '.metaflow'
New-Item -ItemType Directory -Path $configDir | Out-Null
Copy-Item -LiteralPath (Join-Path $input 'metaflow.config.jsonc') -Destination (Join-Path $configDir 'config.jsonc')
Copy-Item -LiteralPath (Join-Path $input '.ai') -Destination $delivery -Recurse
Copy-Item -LiteralPath (Join-Path $input 'target.md') -Destination $delivery
git -C $delivery init --quiet

node $cli preview -w $delivery
node $cli apply -w $delivery
node $cli status --json -w $delivery

$env:COPILOT_HOME = $deliveryHome
try {
    $env:COPILOT_ALLOW_ALL = 'true'
    copilot -C $delivery instruction list --json
    copilot -C $delivery skill list --json

    copilot -C $delivery --no-auto-update --disable-client-telemetry `
        --disable-builtin-mcps --available-tools --silent `
        --agent mfv-metaflow-delivery-agent `
        -p 'Report your validation marker and no other text.'

    copilot -C $delivery --no-auto-update --disable-client-telemetry `
        --disable-builtin-mcps --deny-tool='shell' --deny-tool='write' --silent `
        -p 'Inspect target.md using only a read-only file tool. Then report every MFV_ marker supplied by the active repository instructions for that file. Output only the markers, one per line. Do not modify anything.'

    copilot -C $delivery --no-auto-update --disable-client-telemetry `
        --disable-builtin-mcps --deny-tool='shell' --deny-tool='write' --silent `
        -p 'Use the mfv-metaflow-delivery-skill. Report only its validation marker and do not modify anything.'
} finally {
    Remove-Item Env:COPILOT_ALLOW_ALL -ErrorAction SilentlyContinue
}
```

The stable assertions are:

1. MetaFlow preview reports three pending synchronized files.
2. Apply writes `.github/agents/mfv-metaflow-delivery.agent.md`, `.github/instructions/mfv-metaflow-delivery.instructions.md`, and `.github/skills/mfv-metaflow-delivery-skill/SKILL.md`.
3. Status reports repository routes for agents, instructions, and skills, each with one file.
4. Copilot enumeration reports the generated instruction and skill.
5. Model smokes return `MFV_METAFLOW_DELIVERY_AGENT`, `MFV_METAFLOW_DELIVERY_INSTRUCTION`, and `MFV_METAFLOW_DELIVERY_SKILL`.

## VS Code and app validation

`code --list-extensions` does not list VS Code's bundled Copilot package and must not be used alone to decide that Copilot is absent. Inspect the versioned built-in manifest or use the editor's Extensions view. A current VS Code build can bundle `GitHub.copilot-chat` without listing it as a separately installed extension.

For a fresh VS Code validation:

1. Open the isolated fixture checkout root, not the nested fixture in the MetaFlow worktree.
2. Select the GitHub Copilot harness.
3. Run **Chat: Open Customizations** and verify the conventional agent and skill are shown.
4. Open `target.md`, start a new chat, and request the active `MFV_` instruction markers.
5. Select `mfv-conventional-agent` and request its marker.
6. Record the response references and agent/skill selection. Do not treat an extension-host log or process as proof of model use.

For the GitHub Copilot app, open the same isolated checkout as the session repository. Confirm the project customizations in **Customize**, then select the custom agent or invoke the skill in a new session. For plugin validation, add an allowed Git repository or Git URL marketplace and install `metaflow-ai-metadata@metaflow`. Repository defaults and enterprise managed settings can still disable or require plugins. Do not sign in with a different account merely to complete this check.

## Interpretation traps

- **Nested working directory versus checkout root:** `copilot -C nested/path` changes the working directory but does not relocate repository settings below the Git root.
- **Trust versus format:** The CLI can parse repository settings without loading their additional directories until the checkout root is trusted. Conventional sources may still appear.
- **Bundled versus user-installed extension:** VS Code's `--list-extensions` omitted the bundled Copilot extension. The versioned application manifest proved it was installed; prior extension-host logs proved activation, but neither proves a current chat response.
- **Discovery versus compliance:** Enumeration is deterministic evidence that a source is available. A marker response proves one model session received and followed it, but AI behavior remains nondeterministic.
- **Installation versus publication:** A checkout-local marketplace install reported `source: "live"`. Verify remote availability separately after publishing the marketplace.
- **App installation versus runtime use:** The app binary and version are local installation evidence only. Until a session shows the customization and returns a marker, project discovery remains unverified.
