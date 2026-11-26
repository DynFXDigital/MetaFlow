# MetaFlow and the GitHub Copilot harness

MetaFlow supports two ways to deliver shared customizations for the Copilot harness in VS Code, Copilot CLI, and the GitHub Copilot app. For repository-scoped guidance, synchronize files into the repository that the session opens. For an installable bundle, publish a Copilot-compatible plugin in a marketplace that the client is allowed to use.

## Repository-scoped delivery

Set the relevant artifact types to `synchronize` in `.metaflow/config.jsonc`:

```jsonc
{
    "fileNamingStrategy": "original-unless-conflict",
    "injection": {
        "instructions": "synchronize",
        "skills": "synchronize",
        "agents": "synchronize",
    },
}
```

Preview and apply in VS Code, or run `metaflow preview` and `metaflow apply`. Use the original naming strategy so a skill keeps its required `SKILL.md` name and relative paths. Use a plugin for skills with executable or binary resources that need to retain their original bytes. MetaFlow reports collisions before writing. Changing the destination of an already-managed file requires cleaning or resolving the old output first.

Open or start a new session against the checkout containing the resulting files. Copilot locates `.github/instructions/**/*.instructions.md`, `.github/skills/<name>/SKILL.md` and `.github/agents/*.agent.md` according to its normal discovery rules. For a session on another machine, worktree, or cloud environment, the artifacts must be present in that session's checkout. Where appropriate, review and commit the generated files so that other checkouts include them. Repository-wide `.github/copilot-instructions.md` synchronization has its own explicit consent setting.

The editor can forward supported alternate paths declared in VS Code's `chat.*Locations` settings. Copilot CLI and the app use their own discovery rules. Copilot also supports documented [repository directory settings](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/customization-locations) for directories inside a trusted Git checkout. An enterprise restriction on standalone customizations can still prevent repository files from loading.

## Installable bundles

The bundled `metaflow-ai-metadata@metaflow` plugin contains MetaFlow's reusable skills and published package components. After the marketplace manifest is available from the Git source you choose, install through the client:

| Client             | Install and verify                                                                                                                                                                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code            | Select the **Copilot** session target. In **Chat: Open Customizations**, install the package from the permitted marketplace or use **Install a plugin from source** on an accessible checkout. Verify the enabled plugin and its skills in a new session.                                                         |
| Copilot CLI        | Run `copilot plugin marketplace add DynFXDigital/MetaFlow` and `copilot plugin install metaflow-ai-metadata@metaflow`. For local development, `copilot plugin install ./src/assets/metaflow-ai-metadata` installs the checkout directly. Use `copilot plugin list --json` to inspect installation and enablement. |
| GitHub Copilot app | Add the permitted Git marketplace in **Customize**, then find and install the plugin. Check **Installed** and open a fresh session to verify its skills.                                                                                                                                                          |

The same process applies to your own MetaFlow capability marketplace. Use the marketplace's declared name in `plugin-name@marketplace-name`. A team can review and set that identity in `enabledPlugins` in `.github/copilot/settings.json`, with a permitted source in `extraKnownMarketplaces` where needed. Copilot controls installation, scope, local overrides and enforced policy. Installing a whole plugin exposes its authored package components, so review the package before installing. Prefer the project synchronization route when you need to apply individual file choices from a MetaFlow overlay. Avoid enabling the same component through multiple routes.

**MetaFlow: Status** and `metaflow status --json` report configured routes. Save `copilot plugin list --json` from the intended repository and Copilot profile, then pass that file to `metaflow status --copilot-plugin-list <file>` to compare marketplace identities. A listing shows that profile's reported enablement. Verify discovery and use in the actual session. MetaFlow's experimental editor registration through `chat.pluginLocations` remains available for local workflows.

## Moving from Local

Run `metaflow plan-copilot-prompts --json` to inventory active prompts, identify existing skills and collisions, and review semantic differences before making changes. The bundled `/metaflow-prompt-workflow-migration` skill can guide the conversion. Convert `.prompt.md` workflows to skills. Preserve the ability to invoke them explicitly and review prompt-specific agent, model, tools, arguments, and references when migrating. For the deprecated `@metaflow` participant, use MetaFlow skills or custom agents for authoring and review. Use `MetaFlow: Status` or `metaflow status` for the workspace's actual configuration and diagnostic information. The native VS Code diagnostics tool also depends on extension-tool policy and the editor session.

For a reviewed Copilot repository hook tree, set `injection.hooks: "synchronize"` and `synchronization.copilotNativeHooks: true` in the workspace config. Preview and apply the change. MetaFlow keeps the original names and bytes of the tree under `.github/hooks`, validates the supported command hook format, and protects existing unmanaged files. Start with a version 1 hook JSON file immediately under `hooks/` in the capability and put its dependencies under that tree. Clean or resolve any previously managed prefixed outputs before moving them. Review event semantics, working directories and scripts before enabling a replacement. MetaFlow exposes legacy `hooks.preApply` and `hooks.postApply` as Local hook locations and does not run those paths during Apply.

Alternatively, package hooks in a compatible plugin. VS Code's `chat.hookFilesLocations` setting only serves Local sessions. Copilot may restrict repository hooks, plugin hooks, and MCP tools independently. Verify effective restrictions in the intended client before enabling a replacement hook, and avoid loading the same hook through both routes.

- [VS Code customization migration](https://code.visualstudio.com/docs/agent-customization/migrate-customizations)
- [Copilot plugin and marketplace reference](https://docs.github.com/en/copilot/reference/plugin-and-marketplace-reference)
- [Copilot CLI repository settings](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference)
- [GitHub Copilot app customizations](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app)
- [Cross-client validation and fixtures](copilot-harness-validation.md)
