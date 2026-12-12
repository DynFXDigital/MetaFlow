import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LAYER_TREE_CHECKBOX_IDLE_REFRESH_OPTIONS } from '../../layerTreeCheckboxIdleRefresh';
import { buildTreeSummaryCache, summarizeLayerContents, summarizeRepo } from '../../treeSummary';

function loadCommandHandlers(
    vscodeOverride?: unknown,
): typeof import('../../commands/commandHandlers') {
    const moduleInternals = require('module') as {
        _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown;
    };
    const originalLoad = moduleInternals._load;
    moduleInternals._load = function patchedLoad(
        request: string,
        parent: NodeModule | null,
        isMain: boolean,
    ): unknown {
        if (request === '../views/statusBar') {
            return { updateStatusBar: () => {} };
        }
        if (request === 'vscode') {
            return (
                vscodeOverride ?? {
                    window: {
                        showWarningMessage: async () => undefined,
                        showInformationMessage: async () => undefined,
                        createOutputChannel: () => ({
                            appendLine: () => {},
                            show: () => {},
                            dispose: () => {},
                        }),
                    },
                    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
                    workspace: {
                        workspaceFolders: undefined,
                        getConfiguration: () => ({ get: (_key: string, def: unknown) => def }),
                    },
                    TreeItemCheckboxState: { Checked: 1, Unchecked: 0 },
                    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
                    EventEmitter: class {
                        event(listener: unknown): { dispose: () => void } {
                            void listener;
                            return { dispose: () => {} };
                        }
                        fire(value: unknown): void {
                            void value;
                        }
                    },
                    Uri: { file: (fsPath: string) => ({ fsPath }) },
                }
            );
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    const targetPath = require.resolve('../../commands/commandHandlers');
    delete require.cache[targetPath];

    try {
        return require(targetPath) as typeof import('../../commands/commandHandlers');
    } finally {
        moduleInternals._load = originalLoad;
    }
}

suite('Command handler capability plugin maintenance helpers', () => {
    test('rescans discover new layers once without changing selections or rewriting settings', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-rescan-'));
        const configPath = path.join(root, '.metaflow', 'config.jsonc');
        const repo = path.join(root, 'metadata');
        const addLayer = (name: string) => {
            const prompts = path.join(repo, name, 'prompts');
            fs.mkdirSync(prompts, { recursive: true });
            fs.writeFileSync(path.join(prompts, `${name}.prompt.md`), '# Prompt');
        };
        const subscriptions: { dispose(): void }[] = [];
        const commands = new Map<string, (arg?: unknown) => unknown>();
        const run = async (name: string, arg?: unknown) => {
            const command = commands.get(name);
            assert.ok(command, name);
            return command(arg);
        };
        const store = new Map<string, unknown>();
        const settings = new Map<string, unknown>();
        const writes: string[] = [];
        const noop = () => {};
        const { createState, registerCommands } = loadCommandHandlers({
            EventEmitter: class {
                fire = noop;
            },
            ExtensionMode: { Test: 3 },
            ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
            Uri: { file: (fsPath: string) => ({ fsPath }) },
            window: {
                createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
                showInformationMessage: async () => undefined,
                showErrorMessage: (message: string) => assert.fail(message),
            },
            workspace: {
                workspaceFolders: [{ uri: { fsPath: root, scheme: 'file' } }],
                getConfiguration: () => ({
                    get: (key: string, fallback: unknown) =>
                        key === 'autoApply' ? false : fallback,
                    inspect: (key: string) => ({ workspaceValue: settings.get(key) }),
                    update: async (key: string, value: unknown) => {
                        writes.push(key);
                        settings.set(key, value);
                    },
                }),
            },
            commands: {
                registerCommand: (name: string, fn: (arg?: unknown) => unknown) => {
                    commands.set(name, fn);
                    return { dispose: noop };
                },
                executeCommand: run,
            },
        });
        try {
            addLayer('base');
            addLayer('extra');
            const bundle = path.join(root, 'assets', 'metaflow-ai-metadata');
            const bundledFile = path.join(bundle, 'example.txt');
            fs.mkdirSync(bundle, { recursive: true });
            fs.writeFileSync(bundledFile, 'original');
            fs.mkdirSync(path.dirname(configPath));
            fs.writeFileSync(
                configPath,
                `{
                "compatibilityVersion": 6,
                "metadataRepos": [{ "id": "repo", /* preserve */ "localPath": "metadata" }],
                "profiles": {
                    "default": { "enabledCapabilities": ["repo:base"] },
                    "both": { "enabledCapabilities": ["repo:base", "repo:extra"] }
                },
                "activeProfile": "default"
            }`,
            );
            const state = createState();
            registerCommands(
                {
                    subscriptions,
                    extensionMode: 3,
                    extensionPath: root,
                    globalStorageUri: { fsPath: path.join(root, 'storage') },
                    extension: { id: 'fixture', packageJSON: { version: '1.0.0' } },
                    workspaceState: {
                        get: (key: string) => store.get(key),
                        update: async (key: string, value: unknown) => store.set(key, value),
                    },
                } as never,
                state,
                { clear: noop, delete: noop, set: noop } as never,
                { getCurrentRequest: noop, getSnapshot: noop } as never,
            );

            await run('metaflow.refresh', { skipRepoSync: true });
            assert.ok(settings.has('chat.promptFilesLocations'));
            const initialCache = state.builtInCapability.sourceRoot;
            assert.ok(initialCache && initialCache.startsWith(path.join(root, 'storage')));
            fs.writeFileSync(bundledFile, 'changed');
            const rescan = async (name: string, activeCount: number) => {
                addLayer(name);
                writes.length = 0;
                let scans = 0;
                const nativeFs: typeof fs = require('fs');
                const original = nativeFs.readdirSync;
                nativeFs.readdirSync = new Proxy(original, {
                    apply(target, thisArg, args) {
                        if (args[0] === repo) {
                            scans++;
                        }
                        return Reflect.apply(target, thisArg, args);
                    },
                });
                try {
                    await run('metaflow.rescanRepository', { repoId: 'repo' });
                } finally {
                    nativeFs.readdirSync = original;
                }
                assert.strictEqual(scans, 1);
                const added = state.config?.layerSources?.filter((layer) => layer.path === name);
                assert.strictEqual(added?.length, 1);
                assert.strictEqual(added[0].enabled, false);
                assert.deepStrictEqual(writes, []);
                const profiles = state.treeSummaryCache?.profileSummaries;
                assert.strictEqual(profiles?.both.totalActive, 2);
                assert.strictEqual(profiles?.default.totalActive, activeCount);
                assert.strictEqual(state.effectiveFiles.length, activeCount);
            };
            await rescan('new', 1);
            await run('metaflow.toggleLayer', {
                repoId: 'repo',
                layerPath: 'new',
                checked: true,
                deferRefresh: true,
            });
            await run('metaflow.refresh', LAYER_TREE_CHECKBOX_IDLE_REFRESH_OPTIONS);
            assert.ok(
                state.effectiveFiles.some((file) => file.relativePath === 'prompts/new.prompt.md'),
            );
            assert.deepStrictEqual(writes, ['chat.promptFilesLocations']);
            await rescan('later', 2);
            assert.ok(fs.readFileSync(configPath, 'utf8').includes('/* preserve */'));
            assert.strictEqual(state.builtInCapability.sourceRoot, initialCache);
            await run('metaflow.refresh', { skipRepoSync: true });
            const updatedCache = state.builtInCapability.sourceRoot;
            assert.ok(updatedCache && updatedCache !== initialCache);
            assert.ok(updatedCache.startsWith(path.join(root, 'storage')));
            fs.rmSync(updatedCache, { recursive: true });
            await rescan('after-removal', 2);
            assert.strictEqual(
                fs.readFileSync(path.join(updatedCache, 'example.txt'), 'utf8'),
                'changed',
            );
        } finally {
            subscriptions.forEach((subscription) => subscription.dispose());
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('projects enabled built-in metadata into active tree counts', async () => {
        const { withBuiltInCapabilityProjected } = loadCommandHandlers();
        const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-built-in-counts-'));
        const builtInRoot = path.join(workspaceRoot, 'built-in');
        const instructionPath = path.join(
            builtInRoot,
            '.github',
            'instructions',
            'built-in.instructions.md',
        );
        fs.mkdirSync(path.dirname(instructionPath), { recursive: true });
        fs.writeFileSync(instructionPath, '# built-in\n');

        try {
            const projectedConfig = withBuiltInCapabilityProjected(
                {
                    metadataRepos: [{ id: 'primary', localPath: 'metadata', enabled: true }],
                    layerSources: [{ repoId: 'primary', path: '.', enabled: true }],
                    profiles: { default: {} },
                    activeProfile: 'default',
                },
                {
                    enabled: true,
                    layerEnabled: true,
                    synchronizedFiles: [],
                    sourceRoot: builtInRoot,
                    sourceId: 'dynfxdigital.metaflow-ai',
                    sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
                },
            );

            const effectiveFiles = [
                {
                    relativePath: 'instructions/built-in.instructions.md',
                    sourcePath: instructionPath,
                    sourceLayer: '__metaflow_builtin__/.',
                    sourceRepo: '__metaflow_builtin__',
                    classification: 'plugin' as const,
                },
            ];
            const cache = await buildTreeSummaryCache(
                projectedConfig,
                workspaceRoot,
                effectiveFiles,
                effectiveFiles,
                {
                    enabled: true,
                    layerEnabled: true,
                    synchronizedFiles: [],
                    sourceRoot: builtInRoot,
                    sourceId: 'dynfxdigital.metaflow-ai',
                    sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
                },
            );

            assert.strictEqual(summarizeRepo(cache, '__metaflow_builtin__').totalActive, 1);
            assert.strictEqual(summarizeRepo(cache, '__metaflow_builtin__').totalAvailable, 1);
            assert.strictEqual(
                summarizeLayerContents(cache, '__metaflow_builtin__', '.').totalActive,
                1,
            );
        } finally {
            fs.rmSync(workspaceRoot, { recursive: true, force: true });
        }
    });

    test('filterSettingsEligibleEffectiveFiles keeps built-in native contributions out of settings', () => {
        const { filterSettingsEligibleEffectiveFiles } = loadCommandHandlers();
        const effectiveFiles = [
            {
                sourceRepo: '__metaflow_builtin__',
                sourcePath:
                    'C:/extension/assets/metaflow-ai-metadata/.github/prompts/review.prompt.md',
                relativePath: '.github/prompts/review.prompt.md',
            },
            {
                sourceRepo: 'primary',
                sourcePath: 'C:/metadata/.github/prompts/project.prompt.md',
                relativePath: '.github/prompts/project.prompt.md',
            },
            {
                sourceRepo: 'primary',
                sourcePath:
                    'C:/extension/assets/metaflow-ai-metadata/.github/prompts/overlap.prompt.md',
                relativePath: '.github/prompts/overlap.prompt.md',
            },
        ];

        const eligible = filterSettingsEligibleEffectiveFiles(
            effectiveFiles as never,
            {
                enabled: true,
                layerEnabled: true,
                synchronizedFiles: [],
                sourceRoot: 'C:/extension/assets/metaflow-ai-metadata',
                sourceId: 'dynfxdigital.metaflow-ai',
                sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
            } as never,
        );

        assert.deepStrictEqual(
            eligible.map((file: { sourceRepo?: string }) => file.sourceRepo),
            ['primary'],
            'only ordinary repository artifacts should remain settings-eligible',
        );
    });

    test('mergeCapabilityWarningMessages appends only unique non-empty warnings', () => {
        const { mergeCapabilityWarningMessages } = loadCommandHandlers();
        const warnings = ['Existing warning'];

        const changed = mergeCapabilityWarningMessages(warnings, [
            'Existing warning',
            '  ',
            'New warning',
            'New warning',
            '  Trimmed warning  ',
        ]);

        assert.strictEqual(changed, true);
        assert.deepStrictEqual(warnings, ['Existing warning', 'New warning', 'Trimmed warning']);

        const unchanged = mergeCapabilityWarningMessages(warnings, [
            'Existing warning',
            'New warning',
            'Trimmed warning',
            '',
        ]);

        assert.strictEqual(unchanged, false);
        assert.deepStrictEqual(warnings, ['Existing warning', 'New warning', 'Trimmed warning']);
    });

    test('collectCapabilityPluginMaintenanceWarningMessages formats failures and catalog warnings', () => {
        const { collectCapabilityPluginMaintenanceWarningMessages } = loadCommandHandlers();
        const repoRoot = path.join(os.tmpdir(), 'metaflow-maintenance-warning-root');
        const expectedLocation = path
            .join(repoRoot, 'capabilities/demo/.agents')
            .replace(/\\/g, '/');

        const messages = collectCapabilityPluginMaintenanceWarningMessages({
            repoRoot,
            failures: [
                {
                    layerPath: 'capabilities/demo/.agents',
                    message: 'CAPABILITY.md was not found.',
                },
            ],
            warnings: [
                {
                    code: 'CAPABILITY_AGENT_PLUGIN_MANIFEST_DUPLICATE',
                    message: 'Duplicate agent-plugin plugin name "demo".',
                    filePath: 'C:/repo/capabilities/demo/plugin.json',
                    severity: 'error',
                },
            ],
        });

        assert.deepStrictEqual(messages, [
            `MetaFlow: Failed to maintain plugin metadata for capabilities/demo/.agents. CAPABILITY.md was not found. [${expectedLocation}]`,
            '[CAPABILITY_AGENT_PLUGIN_MANIFEST_DUPLICATE] Duplicate agent-plugin plugin name "demo". [C:/repo/capabilities/demo/plugin.json]',
        ]);
    });

    test('ensureCapabilityManifestAgentPluginEnabled adds agentPlugin to existing frontmatter', () => {
        const { ensureCapabilityManifestAgentPluginEnabled } = loadCommandHandlers();
        const source = [
            '---',
            'name: Demo Capability',
            'description: Demo description',
            '---',
            '',
            '# Capability: Demo Capability',
        ].join('\n');

        const updated = ensureCapabilityManifestAgentPluginEnabled(source);

        assert.strictEqual(updated.changed, true);
        assert.ok(updated.content.includes('agentPlugin: true'));
    });

    test('ensureCapabilityManifestAgentPluginEnabled normalizes false to true without replacing body', () => {
        const { ensureCapabilityManifestAgentPluginEnabled } = loadCommandHandlers();
        const source = [
            '---',
            'name: Demo Capability',
            'agentPlugin: false',
            '---',
            '',
            '## Mission',
        ].join('\n');

        const updated = ensureCapabilityManifestAgentPluginEnabled(source);

        assert.strictEqual(updated.changed, true);
        assert.ok(updated.content.includes('agentPlugin: true'));
        assert.ok(updated.content.includes('## Mission'));
    });

    test('resolveSettingsEntryTarget forces chat.pluginLocations into user scope', () => {
        const { resolveSettingsEntryTarget } = loadCommandHandlers();

        const result = resolveSettingsEntryTarget('chat.pluginLocations', {
            requested: 'workspace',
            effective: 'workspace',
            configurationTarget: 2,
        });

        assert.deepStrictEqual(result, {
            requested: 'user',
            effective: 'user',
            configurationTarget: 1,
        });
    });

    test('resolveSettingsEntryTarget leaves non-plugin settings on the configured target', () => {
        const { resolveSettingsEntryTarget } = loadCommandHandlers();

        const result = resolveSettingsEntryTarget('chat.instructionsFilesLocations', {
            requested: 'workspaceFolder',
            effective: 'workspaceFolder',
            configurationTarget: 3,
        });

        assert.deepStrictEqual(result, {
            requested: 'workspaceFolder',
            effective: 'workspaceFolder',
            configurationTarget: 3,
        });
    });

    test('formatManagedSettingsStateSummary reports deduplicated keys across scopes', () => {
        const { formatManagedSettingsStateSummary } = loadCommandHandlers();

        const summary = formatManagedSettingsStateSummary({
            workspaceState: {
                get: () => ({
                    effectiveTarget: 'workspace',
                    managedEntries: {
                        workspace: {
                            'chat.instructionsFilesLocations': { a: true },
                        },
                        user: {
                            'chat.pluginLocations': { b: true },
                            'chat.instructionsFilesLocations': { c: true },
                        },
                    },
                }),
            },
        } as unknown as Parameters<typeof formatManagedSettingsStateSummary>[0]);

        assert.deepStrictEqual(summary, {
            target: 'workspace',
            keys: 'chat.instructionsFilesLocations, chat.pluginLocations',
        });
    });

    test('formatManagedSettingsStateSummary reports none when no managed keys exist', () => {
        const { formatManagedSettingsStateSummary } = loadCommandHandlers();

        const summary = formatManagedSettingsStateSummary({
            workspaceState: {
                get: () => ({}),
            },
        } as unknown as Parameters<typeof formatManagedSettingsStateSummary>[0]);

        assert.deepStrictEqual(summary, {
            target: 'none',
            keys: 'none',
        });
    });

    test('clearManagedWorkspaceSettings removes managed entries from workspace and user scopes', async () => {
        const workspaceValues = new Map<string, unknown>([
            [
                'chat.instructionsFilesLocations',
                { '.ai/ai-metadata/standards/sdlc/instructions': true },
            ],
        ]);
        const globalValues = new Map<string, unknown>([
            ['chat.pluginLocations', { '../repo/capabilities/plugin-smoke': true }],
        ]);
        const workspaceStateStore = new Map<string, unknown>([
            [
                'metaflow.settingsInjection.v1',
                {
                    effectiveTarget: 'workspace',
                    managedEntries: {
                        workspace: {
                            'chat.instructionsFilesLocations': {
                                '.ai/ai-metadata/standards/sdlc/instructions': true,
                            },
                        },
                        user: {
                            'chat.pluginLocations': {
                                '../repo/capabilities/plugin-smoke': true,
                            },
                        },
                    },
                },
            ],
        ]);

        const makeConfig = () => ({
            get: (_key: string, defaultValue: unknown) => defaultValue,
            inspect: (key: string) => ({
                globalValue: globalValues.get(key),
                workspaceValue: workspaceValues.get(key),
                workspaceFolderValue: undefined,
            }),
            update: async (key: string, value: unknown, target: number) => {
                if (target === 1) {
                    if (value === undefined) {
                        globalValues.delete(key);
                    } else {
                        globalValues.set(key, value);
                    }
                    return;
                }

                if (target === 2) {
                    if (value === undefined) {
                        workspaceValues.delete(key);
                    } else {
                        workspaceValues.set(key, value);
                    }
                    return;
                }

                throw new Error(`Unexpected target ${target}`);
            },
        });

        const mockVscode = {
            window: {
                showWarningMessage: async () => undefined,
                showInformationMessage: async () => undefined,
                createOutputChannel: () => ({
                    appendLine: () => {},
                    show: () => {},
                    dispose: () => {},
                }),
            },
            ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
            workspace: {
                workspaceFolders: undefined,
                getConfiguration: (_section?: string, resource?: { fsPath?: string }) => {
                    void resource;
                    return makeConfig();
                },
            },
            TreeItemCheckboxState: { Checked: 1, Unchecked: 0 },
            TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
            EventEmitter: class {
                event(listener: unknown): { dispose: () => void } {
                    void listener;
                    return { dispose: () => {} };
                }
                fire(value: unknown): void {
                    void value;
                }
            },
            Uri: { file: (fsPath: string) => ({ fsPath }) },
        };

        const { clearManagedWorkspaceSettings } = loadCommandHandlers(mockVscode);

        await clearManagedWorkspaceSettings(
            {
                uri: { fsPath: 'C:/workspace/project' },
                name: 'project',
                index: 0,
            } as unknown as Parameters<typeof clearManagedWorkspaceSettings>[0],
            {
                workspaceState: {
                    get: (key: string) => workspaceStateStore.get(key),
                    update: async (key: string, value: unknown) => {
                        workspaceStateStore.set(key, value);
                    },
                },
            } as unknown as Parameters<typeof clearManagedWorkspaceSettings>[1],
        );

        assert.strictEqual(workspaceValues.get('chat.instructionsFilesLocations'), undefined);
        assert.strictEqual(globalValues.get('chat.pluginLocations'), undefined);
        assert.deepStrictEqual(workspaceStateStore.get('metaflow.settingsInjection.v1'), {});
    });

    test('injectWorkspaceSettings removes stale plugin roots from user scope when no plugin entries remain', async () => {
        const globalValues = new Map<string, unknown>([
            [
                'chat.pluginLocations',
                { '../repo/capabilities/plugin-smoke': true, '../user/other-plugin': true },
            ],
        ]);
        const workspaceStateStore = new Map<string, unknown>([
            [
                'metaflow.settingsInjection.v1',
                {
                    effectiveTarget: 'workspace',
                    managedEntries: {
                        user: {
                            'chat.pluginLocations': {
                                '../repo/capabilities/plugin-smoke': true,
                            },
                        },
                    },
                },
            ],
        ]);

        const makeConfig = () => ({
            get: (_key: string, defaultValue: unknown) => defaultValue,
            inspect: (key: string) => ({
                globalValue: globalValues.get(key),
                workspaceValue: undefined,
                workspaceFolderValue: undefined,
            }),
            update: async (key: string, value: unknown, target: number) => {
                if (target !== 1) {
                    throw new Error(`Unexpected target ${target}`);
                }

                if (value === undefined) {
                    globalValues.delete(key);
                } else {
                    globalValues.set(key, value);
                }
            },
        });

        const mockVscode = {
            window: {
                showWarningMessage: async () => undefined,
                showInformationMessage: async () => undefined,
                createOutputChannel: () => ({
                    appendLine: () => {},
                    show: () => {},
                    dispose: () => {},
                }),
            },
            ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
            workspace: {
                workspaceFolders: undefined,
                getConfiguration: (_section?: string, resource?: { fsPath?: string }) => {
                    void resource;
                    return makeConfig();
                },
            },
            TreeItemCheckboxState: { Checked: 1, Unchecked: 0 },
            TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
            EventEmitter: class {
                event(listener: unknown): { dispose: () => void } {
                    void listener;
                    return { dispose: () => {} };
                }
                fire(value: unknown): void {
                    void value;
                }
            },
            Uri: { file: (fsPath: string) => ({ fsPath }) },
        };

        const { injectWorkspaceSettings } = loadCommandHandlers(mockVscode);

        await injectWorkspaceSettings(
            {
                uri: { fsPath: 'C:/workspace/project' },
                name: 'project',
                index: 0,
            } as Parameters<typeof injectWorkspaceSettings>[0],
            {} as Parameters<typeof injectWorkspaceSettings>[1],
            [],
            {
                workspaceState: {
                    get: (key: string) => workspaceStateStore.get(key),
                    update: async (key: string, value: unknown) => {
                        workspaceStateStore.set(key, value);
                    },
                },
            } as unknown as Parameters<typeof injectWorkspaceSettings>[3],
            {
                enabled: false,
                layerEnabled: false,
                disabledByUser: true,
                synchronizedFiles: [],
                layerStates: {},
                sourceRoot: 'C:/extension/assets/metaflow-ai-metadata',
                sourceId: 'dynfxdigital.metaflow-ai',
                sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
            } as Parameters<typeof injectWorkspaceSettings>[4],
        );

        assert.deepStrictEqual(globalValues.get('chat.pluginLocations'), {
            '../user/other-plugin': true,
        });
        assert.deepStrictEqual(workspaceStateStore.get('metaflow.settingsInjection.v1'), {
            requestedTarget: 'workspace',
            effectiveTarget: 'workspace',
            managedEntries: {},
        });
    });

    test('injectWorkspaceSettings prunes stale local plugin enablement when policy returns to settings', async () => {
        const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-policy-settings-'));
        const metadataRoot = path.join(workspaceRoot, '..', 'metadata');
        const stalePluginRoot = path.join(metadataRoot, 'capabilities', 'plugin-smoke');
        const agentPath = path.join(stalePluginRoot, '.github', 'agents', 'reviewer.agent.md');
        const otherPluginRoot = path.join(workspaceRoot, '..', 'other-plugin');
        const copilotSettingsPath = path.join(
            workspaceRoot,
            '.github',
            'copilot',
            'settings.local.json',
        );
        const stalePluginUri = `file:///${stalePluginRoot.replace(/\\/g, '/')}`;
        const otherPluginUri = `file:///${otherPluginRoot.replace(/\\/g, '/')}`;
        const workspaceValues = new Map<string, unknown>();
        const globalValues = new Map<string, unknown>();
        const workspaceStateStore = new Map<string, unknown>([
            [
                'metaflow.settingsInjection.v1',
                {
                    effectiveTarget: 'workspace',
                    managedEntries: {},
                },
            ],
        ]);

        try {
            fs.mkdirSync(path.dirname(agentPath), { recursive: true });
            fs.writeFileSync(agentPath, '# Reviewer\n', 'utf-8');
            fs.mkdirSync(path.dirname(copilotSettingsPath), { recursive: true });
            fs.writeFileSync(
                copilotSettingsPath,
                JSON.stringify(
                    {
                        enabledPlugins: {
                            [stalePluginUri]: true,
                            [otherPluginUri]: true,
                        },
                    },
                    null,
                    2,
                ) + '\n',
                'utf-8',
            );

            const makeConfig = () => ({
                get: (_key: string, defaultValue: unknown) => defaultValue,
                inspect: (key: string) => ({
                    globalValue: globalValues.get(key),
                    workspaceValue: workspaceValues.get(key),
                    workspaceFolderValue: undefined,
                }),
                update: async (key: string, value: unknown, target: number) => {
                    const targetMap = target === 1 ? globalValues : workspaceValues;
                    if (value === undefined) {
                        targetMap.delete(key);
                    } else {
                        targetMap.set(key, value);
                    }
                },
            });

            const mockVscode = {
                window: {
                    showWarningMessage: async () => undefined,
                    showInformationMessage: async () => undefined,
                    createOutputChannel: () => ({
                        appendLine: () => {},
                        show: () => {},
                        dispose: () => {},
                    }),
                },
                ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
                workspace: {
                    workspaceFolders: undefined,
                    getConfiguration: (_section?: string, resource?: { fsPath?: string }) => {
                        void resource;
                        return makeConfig();
                    },
                },
                TreeItemCheckboxState: { Checked: 1, Unchecked: 0 },
                TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
                EventEmitter: class {
                    event(listener: unknown): { dispose: () => void } {
                        void listener;
                        return { dispose: () => {} };
                    }
                    fire(value: unknown): void {
                        void value;
                    }
                },
                Uri: {
                    file: (fsPath: string) => ({
                        fsPath,
                        toString: () => `file:///${fsPath.replace(/\\/g, '/')}`,
                    }),
                },
            };

            const { injectWorkspaceSettings } = loadCommandHandlers(mockVscode);

            await injectWorkspaceSettings(
                {
                    uri: { fsPath: workspaceRoot },
                    name: 'project',
                    index: 0,
                } as Parameters<typeof injectWorkspaceSettings>[0],
                {
                    metadataRepos: [
                        {
                            id: 'primary',
                            localPath: metadataRoot,
                            enabled: true,
                        },
                    ],
                } as Parameters<typeof injectWorkspaceSettings>[1],
                [
                    {
                        relativePath: '.github/agents/reviewer.agent.md',
                        sourcePath: agentPath,
                        sourceLayer: 'primary/capabilities/plugin-smoke',
                        classification: 'settings',
                    },
                ] as Parameters<typeof injectWorkspaceSettings>[2],
                {
                    workspaceState: {
                        get: (key: string) => workspaceStateStore.get(key),
                        update: async (key: string, value: unknown) => {
                            workspaceStateStore.set(key, value);
                        },
                    },
                } as unknown as Parameters<typeof injectWorkspaceSettings>[3],
                {
                    enabled: false,
                    layerEnabled: false,
                    disabledByUser: true,
                    synchronizedFiles: [],
                    layerStates: {},
                    sourceRoot: undefined,
                    sourceId: 'dynfxdigital.metaflow-ai',
                    sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
                } as Parameters<typeof injectWorkspaceSettings>[4],
            );

            assert.deepStrictEqual(workspaceValues.get('chat.agentFilesLocations'), {
                '../metadata/capabilities/plugin-smoke/.github/agents': true,
            });

            const updatedSettings = JSON.parse(fs.readFileSync(copilotSettingsPath, 'utf-8')) as {
                enabledPlugins?: Record<string, boolean>;
            };
            assert.deepStrictEqual(updatedSettings.enabledPlugins, {
                [otherPluginUri]: true,
            });
        } finally {
            fs.rmSync(workspaceRoot, { recursive: true, force: true });
            fs.rmSync(metadataRoot, { recursive: true, force: true });
            fs.rmSync(otherPluginRoot, { recursive: true, force: true });
        }
    });

    test('injectWorkspaceSettings deletes empty local plugin settings after stale cleanup', async () => {
        const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-policy-empty-'));
        const metadataRoot = path.join(workspaceRoot, '..', 'metadata-empty');
        const stalePluginRoot = path.join(metadataRoot, 'capabilities', 'plugin-smoke');
        const agentPath = path.join(stalePluginRoot, '.github', 'agents', 'reviewer.agent.md');
        const copilotSettingsPath = path.join(
            workspaceRoot,
            '.github',
            'copilot',
            'settings.local.json',
        );
        const stalePluginUri = `file:///${stalePluginRoot.replace(/\\/g, '/')}`;
        const workspaceValues = new Map<string, unknown>();
        const workspaceStateStore = new Map<string, unknown>([
            [
                'metaflow.settingsInjection.v1',
                {
                    effectiveTarget: 'workspace',
                    managedEntries: {},
                },
            ],
        ]);

        try {
            fs.mkdirSync(path.dirname(agentPath), { recursive: true });
            fs.writeFileSync(agentPath, '# Reviewer\n', 'utf-8');
            fs.mkdirSync(path.dirname(copilotSettingsPath), { recursive: true });
            fs.writeFileSync(
                copilotSettingsPath,
                JSON.stringify({ enabledPlugins: { [stalePluginUri]: true } }, null, 2) + '\n',
                'utf-8',
            );

            const makeConfig = () => ({
                get: (_key: string, defaultValue: unknown) => defaultValue,
                inspect: (key: string) => ({
                    globalValue: undefined,
                    workspaceValue: workspaceValues.get(key),
                    workspaceFolderValue: undefined,
                }),
                update: async (key: string, value: unknown, target: number) => {
                    if (target !== 2) {
                        return;
                    }
                    if (value === undefined) {
                        workspaceValues.delete(key);
                    } else {
                        workspaceValues.set(key, value);
                    }
                },
            });

            const mockVscode = {
                window: {
                    showWarningMessage: async () => undefined,
                    showInformationMessage: async () => undefined,
                    createOutputChannel: () => ({
                        appendLine: () => {},
                        show: () => {},
                        dispose: () => {},
                    }),
                },
                ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
                workspace: {
                    workspaceFolders: undefined,
                    getConfiguration: (_section?: string, resource?: { fsPath?: string }) => {
                        void resource;
                        return makeConfig();
                    },
                },
                TreeItemCheckboxState: { Checked: 1, Unchecked: 0 },
                TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
                EventEmitter: class {
                    event(listener: unknown): { dispose: () => void } {
                        void listener;
                        return { dispose: () => {} };
                    }
                    fire(value: unknown): void {
                        void value;
                    }
                },
                Uri: {
                    file: (fsPath: string) => ({
                        fsPath,
                        toString: () => `file:///${fsPath.replace(/\\/g, '/')}`,
                    }),
                },
            };

            const { injectWorkspaceSettings } = loadCommandHandlers(mockVscode);

            await injectWorkspaceSettings(
                {
                    uri: { fsPath: workspaceRoot },
                    name: 'project',
                    index: 0,
                } as Parameters<typeof injectWorkspaceSettings>[0],
                {
                    metadataRepos: [
                        {
                            id: 'primary',
                            localPath: metadataRoot,
                            enabled: true,
                        },
                    ],
                } as Parameters<typeof injectWorkspaceSettings>[1],
                [
                    {
                        relativePath: '.github/agents/reviewer.agent.md',
                        sourcePath: agentPath,
                        sourceLayer: 'primary/capabilities/plugin-smoke',
                        classification: 'settings',
                    },
                ] as Parameters<typeof injectWorkspaceSettings>[2],
                {
                    workspaceState: {
                        get: (key: string) => workspaceStateStore.get(key),
                        update: async (key: string, value: unknown) => {
                            workspaceStateStore.set(key, value);
                        },
                    },
                } as unknown as Parameters<typeof injectWorkspaceSettings>[3],
                {
                    enabled: false,
                    layerEnabled: false,
                    disabledByUser: true,
                    synchronizedFiles: [],
                    layerStates: {},
                    sourceRoot: undefined,
                    sourceId: 'dynfxdigital.metaflow-ai',
                    sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
                } as Parameters<typeof injectWorkspaceSettings>[4],
            );

            assert.deepStrictEqual(workspaceValues.get('chat.agentFilesLocations'), {
                '../metadata-empty/capabilities/plugin-smoke/.github/agents': true,
            });
            assert.strictEqual(fs.existsSync(copilotSettingsPath), false);
        } finally {
            fs.rmSync(workspaceRoot, { recursive: true, force: true });
            fs.rmSync(metadataRoot, { recursive: true, force: true });
        }
    });

    test('ensureLocalGitExcludeEntry records machine-local Copilot plugin settings in git info exclude', async () => {
        const { ensureLocalGitExcludeEntry } = loadCommandHandlers();
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-local-exclude-'));
        try {
            fs.mkdirSync(path.join(repoRoot, '.git', 'info'), { recursive: true });

            await ensureLocalGitExcludeEntry(repoRoot, '.github/copilot/settings.local.json');
            await ensureLocalGitExcludeEntry(repoRoot, '.github/copilot/settings.local.json');

            const entries = fs
                .readFileSync(path.join(repoRoot, '.git', 'info', 'exclude'), 'utf-8')
                .split(/\r?\n/)
                .filter(Boolean);
            assert.deepStrictEqual(entries, ['.github/copilot/settings.local.json']);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    test('maintainWorkspaceConfigCleanup canonicalizes config explicitly and is idempotent', async () => {
        const { maintainWorkspaceConfigCleanup } = loadCommandHandlers();
        const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-config-cleanup-'));
        try {
            const configDirectory = path.join(workspaceRoot, '.metaflow');
            fs.mkdirSync(configDirectory, { recursive: true });
            const configPath = path.join(configDirectory, 'config.jsonc');
            fs.writeFileSync(
                configPath,
                [
                    '{',
                    '  // Preserve this author comment.',
                    '  "metadataRepos": [',
                    '    { "id": "primary", "localPath": ".ai/metadata" }',
                    '  ],',
                    '  "profiles": {',
                    '    "default": {',
                    '      "enabledCapabilities": ["primary:z", "primary:a"]',
                    '    }',
                    '  },',
                    '  "activeProfile": "default",',
                    '  "compatibilityVersion": 3,',
                    '  "filters": { "include": [], "exclude": [] }',
                    '}',
                ].join('\n'),
                'utf-8',
            );

            const first = await maintainWorkspaceConfigCleanup(workspaceRoot);
            const cleanedContent = fs.readFileSync(configPath, 'utf-8');
            assert.strictEqual(path.normalize(first.configPath), path.normalize(configPath));
            assert.strictEqual(first.changed, true);
            assert.ok(cleanedContent.includes('// Preserve this author comment.'));
            assert.strictEqual(cleanedContent.includes('"filters"'), false);
            assert.ok(
                cleanedContent.indexOf('"primary:a"') < cleanedContent.indexOf('"primary:z"'),
            );

            const second = await maintainWorkspaceConfigCleanup(workspaceRoot);
            assert.strictEqual(second.changed, false);
            assert.strictEqual(fs.readFileSync(configPath, 'utf-8'), cleanedContent);
        } finally {
            fs.rmSync(workspaceRoot, { recursive: true, force: true });
        }
    });

    test('buildMaintainedCapabilityPluginManifestJson creates a valid plugin scaffold when absent', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();
        const result = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'Demo Capability',
            capabilityDescription: 'Demo package description.',
            capabilityDirectoryName: 'demo-capability',
        });

        const parsed = JSON.parse(result.content) as {
            name?: string;
            displayName?: string;
            version?: string;
            keywords?: string[];
            agents?: string;
            commands?: string;
            skills?: string;
            rules?: string;
            metaflow?: { pluginHosts?: string[]; minimumMetaflowVersion?: string };
        };

        assert.strictEqual(parsed.name, 'demo-capability');
        assert.strictEqual(parsed.displayName, 'Demo Capability');
        assert.strictEqual(parsed.version, '0.1.0');
        assert.deepStrictEqual(parsed.keywords, []);
        assert.strictEqual(parsed.agents, '.github/agents');
        assert.strictEqual(parsed.commands, '.github/commands');
        assert.strictEqual(parsed.skills, '.github/skills');
        assert.deepStrictEqual(parsed.metaflow?.pluginHosts, ['github-copilot']);
        assert.strictEqual(parsed.metaflow?.minimumMetaflowVersion, '^0.1.0');
        assert.strictEqual(result.changed, true);
    });

    test('buildMaintainedCapabilityPluginManifestJson creates a strict v1 scaffold when explicitly eligible', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();
        const result = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'Portable Tools',
            capabilityDescription: 'Portable package description.',
            capabilityDirectoryName: 'portable-tools',
            disposition: 'prefer-standard',
            standardPackageEligible: true,
        });

        const parsed = JSON.parse(result.content) as Record<string, unknown>;
        assert.strictEqual(
            parsed.$schema,
            'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        );
        assert.strictEqual(parsed.name, 'portable-tools');
        assert.strictEqual(parsed.version, '0.1.0');
        assert.strictEqual(parsed.description, 'Portable package description.');
        assert.strictEqual('displayName' in parsed, false);
        assert.strictEqual('metaflow' in parsed, false);
        assert.strictEqual('skills' in parsed, false);
    });

    test('standard package shape rejects agent metadata but permits unrelated GitHub workflows', () => {
        const { isLosslesslyStandardAgentPluginPackageShape } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-shape-'));
        try {
            fs.mkdirSync(path.join(tempRoot, '.github', 'workflows'), { recursive: true });
            assert.strictEqual(isLosslesslyStandardAgentPluginPackageShape(tempRoot), true);

            fs.mkdirSync(path.join(tempRoot, '.github', 'prompts'), { recursive: true });
            assert.strictEqual(isLosslesslyStandardAgentPluginPackageShape(tempRoot), false);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('buildMaintainedCapabilityPluginManifestJson preserves unrelated fields while repairing managed metadata', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();
        const result = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'Demo Capability',
            capabilityDescription: 'Demo package description.',
            capabilityDirectoryName: 'demo-capability',
            existingRawText: JSON.stringify(
                {
                    name: 'custom-demo-capability',
                    version: '2.3.4',
                    keywords: ['existing', 'metaflow', 'agent-plugin', 'capability'],
                    agents: 'agents',
                    metaflow: { pluginHosts: ['github-copilot', 'claude-code'] },
                },
                null,
                2,
            ),
        });

        const parsed = JSON.parse(result.content) as {
            name?: string;
            displayName?: string;
            version?: string;
            keywords?: string[];
            agents?: string;
            commands?: string;
            skills?: string;
            rules?: string;
            metaflow?: { pluginHosts?: string[]; minimumMetaflowVersion?: string };
        };

        assert.strictEqual(parsed.name, 'custom-demo-capability');
        assert.strictEqual(parsed.displayName, 'Demo Capability');
        assert.strictEqual(parsed.version, '2.3.4');
        assert.deepStrictEqual(parsed.keywords, ['existing']);
        assert.strictEqual(parsed.agents, 'agents');
        assert.strictEqual(parsed.commands, '.github/commands');
        assert.strictEqual(parsed.skills, '.github/skills');
        assert.strictEqual(parsed.rules, '.github/instructions');
        assert.deepStrictEqual(parsed.metaflow?.pluginHosts, ['claude-code', 'github-copilot']);
        assert.strictEqual(parsed.metaflow?.minimumMetaflowVersion, '^0.1.0');
    });

    test('buildMaintainedCapabilityPluginManifestJson preserves strict Agent Plugins v1 bytes', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();
        const existingRawText = [
            '{',
            '  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",',
            '  "name": "portable.tools",',
            '  "description": "Portable tools"',
            '}',
            '',
        ].join('\n');

        const result = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'Portable Tools',
            capabilityDescription: 'A description that must not replace the portable manifest.',
            capabilityDirectoryName: 'portable-tools',
            existingRawText,
        });

        assert.strictEqual(result.content, existingRawText);
        assert.strictEqual(result.changed, false);
        const parsed = JSON.parse(result.content) as Record<string, unknown>;
        assert.strictEqual('displayName' in parsed, false);
        assert.strictEqual('metaflow' in parsed, false);
        assert.strictEqual('skills' in parsed, false);
    });

    test('buildMaintainedCapabilityPluginManifestJson rejects unsupported Agent Plugins schemas without rewriting', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();

        assert.throws(
            () =>
                buildMaintainedCapabilityPluginManifestJson({
                    capabilityName: 'Future Portable Tools',
                    capabilityDirectoryName: 'future-portable-tools',
                    existingRawText: JSON.stringify({
                        $schema: 'https://agent-plugins.org/schemas/2.0.0/plugin.schema.json',
                        name: 'future.tools',
                    }),
                }),
            /unsupported Agent Plugins schema/,
        );
    });

    test('buildMaintainedCapabilityPluginManifestJson preserves friendly names when normalizing legacy plugin names', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();
        const result = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'PDLC Architecture And Design',
            capabilityDirectoryName: 'pdlc-architecture-design',
            existingRawText: JSON.stringify({
                name: 'PDLC Architecture And Design',
                version: '0.1.0',
                description: 'Architecture guidance.',
            }),
        });

        const parsed = JSON.parse(result.content) as {
            name?: string;
            displayName?: string;
        };

        assert.strictEqual(parsed.name, 'pdlc-architecture-and-design');
        assert.strictEqual(parsed.displayName, 'PDLC Architecture And Design');
    });

    test('buildMaintainedCapabilityPluginManifestJson canonicalizes equivalent field and array order', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();
        const first = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'Demo Capability',
            capabilityDescription: 'Demo package description.',
            capabilityDirectoryName: 'demo-capability',
            existingRawText: JSON.stringify({
                metaflow: {
                    minimumMetaflowVersion: '^0.1.0',
                    pluginHosts: ['github-copilot', 'claude-code'],
                },
                keywords: ['zeta', 'alpha'],
                author: { url: 'https://example.test', name: 'Example' },
                name: 'demo-capability',
                displayName: 'Demo Capability',
                version: '1.0.0',
                description: 'Demo package description.',
                customMetadata: { z: 1, a: 2 },
                agents: '.github/agents',
                commands: '.github/commands',
                skills: '.github/skills',
                rules: '.github/instructions',
            }),
        });
        const second = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'Demo Capability',
            capabilityDescription: 'Demo package description.',
            capabilityDirectoryName: 'demo-capability',
            existingRawText: JSON.stringify({
                name: 'demo-capability',
                displayName: 'Demo Capability',
                version: '1.0.0',
                description: 'Demo package description.',
                author: { name: 'Example', url: 'https://example.test' },
                keywords: ['alpha', 'zeta'],
                agents: '.github/agents',
                commands: '.github/commands',
                skills: '.github/skills',
                rules: '.github/instructions',
                metaflow: {
                    pluginHosts: ['claude-code', 'github-copilot'],
                    minimumMetaflowVersion: '^0.1.0',
                },
                customMetadata: { a: 2, z: 1 },
            }),
        });
        const third = buildMaintainedCapabilityPluginManifestJson({
            capabilityName: 'Demo Capability',
            capabilityDescription: 'Demo package description.',
            capabilityDirectoryName: 'demo-capability',
            existingRawText: first.content,
        });

        assert.strictEqual(first.content, second.content);
        assert.deepStrictEqual(JSON.parse(first.content).keywords, ['alpha', 'zeta']);
        assert.strictEqual(first.changed, true);
        assert.strictEqual(second.changed, true);
        assert.strictEqual(third.changed, false);
    });

    test('buildMaintainedCapabilityPluginManifestJson omits component paths absent from the package', () => {
        const { buildMaintainedCapabilityPluginManifestJson } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-components-'));
        try {
            fs.mkdirSync(path.join(tempRoot, '.github', 'agents'), { recursive: true });
            fs.mkdirSync(path.join(tempRoot, '.github', 'skills'), { recursive: true });
            fs.writeFileSync(
                path.join(tempRoot, '.github', 'commands'),
                'not a component directory',
                'utf-8',
            );

            const result = buildMaintainedCapabilityPluginManifestJson({
                capabilityName: 'Demo Capability',
                capabilityDirectoryName: 'demo-capability',
                capabilityDirectoryPath: tempRoot,
                existingRawText: JSON.stringify({
                    agents: '.github/agents',
                    commands: '.github/commands',
                    skills: '.github/skills',
                    rules: '.github/instructions',
                }),
            });
            const parsed = JSON.parse(result.content) as Record<string, unknown>;

            assert.strictEqual(parsed.agents, '.github/agents');
            assert.strictEqual(parsed.skills, '.github/skills');
            assert.strictEqual('commands' in parsed, false);
            assert.strictEqual('rules' in parsed, false);
            assert.strictEqual(result.changed, true);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('maintainCapabilityPluginMetadataInDirectory creates missing plugin data for one capability directory', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-maintain-'));
        try {
            fs.writeFileSync(
                path.join(tempRoot, 'CAPABILITY.md'),
                [
                    '---',
                    'name: Demo Capability',
                    'description: Demo description',
                    '---',
                    '',
                    '# Capability: Demo Capability',
                ].join('\n'),
                'utf-8',
            );

            const result = await maintainCapabilityPluginMetadataInDirectory(tempRoot);
            assert.strictEqual(result.manifestChanged, true);
            assert.strictEqual(result.pluginJsonChanged, true);

            const manifestText = fs.readFileSync(path.join(tempRoot, 'CAPABILITY.md'), 'utf-8');
            assert.ok(manifestText.includes('agentPlugin: true'));

            const pluginJson = JSON.parse(
                fs.readFileSync(path.join(tempRoot, 'plugin.json'), 'utf-8'),
            ) as {
                name?: string;
                agents?: string;
                commands?: string;
                rules?: string;
                metaflow?: { pluginHosts?: string[] };
            };
            assert.ok(pluginJson.name?.startsWith('metaflow-plugin-maintain-'));
            assert.strictEqual('agents' in pluginJson, false);
            assert.strictEqual('commands' in pluginJson, false);
            assert.strictEqual('rules' in pluginJson, false);
            assert.deepStrictEqual(pluginJson.metaflow?.pluginHosts, ['github-copilot']);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('prefer-standard creates strict v1 for a valid portable package without changing its descriptor', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-prefer-v1-'));
        try {
            const descriptorPath = path.join(tempRoot, 'CAPABILITY.md');
            const descriptorContent = [
                '---',
                'name: Portable Tools',
                'description: Portable package description.',
                '---',
                '',
                '# Portable Tools',
            ].join('\n');
            fs.writeFileSync(descriptorPath, descriptorContent, 'utf-8');
            const skillRoot = path.join(tempRoot, 'skills', 'portable-tool');
            fs.mkdirSync(skillRoot, { recursive: true });
            fs.writeFileSync(
                path.join(skillRoot, 'SKILL.md'),
                [
                    '---',
                    'name: portable-tool',
                    'description: Use the portable tool.',
                    '---',
                    '',
                    '# Portable tool',
                ].join('\n'),
                'utf-8',
            );

            const result = await maintainCapabilityPluginMetadataInDirectory(tempRoot, {
                disposition: 'prefer-standard',
            });
            const plugin = JSON.parse(
                fs.readFileSync(path.join(tempRoot, 'plugin.json'), 'utf-8'),
            ) as Record<string, unknown>;

            assert.strictEqual(result.pluginFormat, 'agent-plugins-v1');
            assert.strictEqual(result.pluginJsonChanged, true);
            assert.strictEqual(result.descriptorChanged, false);
            assert.strictEqual(
                plugin.$schema,
                'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            );
            assert.strictEqual('displayName' in plugin, false);
            assert.strictEqual('metaflow' in plugin, false);
            assert.strictEqual(fs.readFileSync(descriptorPath, 'utf-8'), descriptorContent);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('prefer-standard preserves Copilot metadata by creating the legacy manifest shape', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-prefer-host-'));
        try {
            fs.writeFileSync(
                path.join(tempRoot, 'README.md'),
                '---\nname: Host Package\ndescription: Host metadata package.\n---\n',
                'utf-8',
            );
            const promptPath = path.join(tempRoot, '.github', 'prompts', 'review.prompt.md');
            fs.mkdirSync(path.dirname(promptPath), { recursive: true });
            fs.writeFileSync(promptPath, '# Review\n', 'utf-8');

            const result = await maintainCapabilityPluginMetadataInDirectory(tempRoot, {
                disposition: 'prefer-standard',
            });
            const plugin = JSON.parse(
                fs.readFileSync(path.join(tempRoot, 'plugin.json'), 'utf-8'),
            ) as Record<string, unknown>;

            assert.strictEqual(result.pluginFormat, 'legacy-host');
            assert.strictEqual('$schema' in plugin, false);
            assert.deepStrictEqual((plugin.metaflow as { pluginHosts?: string[] }).pluginHosts, [
                'github-copilot',
            ]);
            assert.strictEqual(fs.readFileSync(promptPath, 'utf-8'), '# Review\n');
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('standard-oriented modes never convert an existing legacy manifest', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-legacy-keep-'));
        try {
            fs.writeFileSync(
                path.join(tempRoot, 'README.md'),
                '---\nname: Existing Host Package\ndescription: Existing host package.\n---\n',
                'utf-8',
            );
            fs.mkdirSync(path.join(tempRoot, '.github', 'skills'), { recursive: true });
            fs.writeFileSync(
                path.join(tempRoot, 'plugin.json'),
                `${JSON.stringify(
                    {
                        name: 'existing-host-package',
                        version: '1.0.0',
                        description: 'Existing host package.',
                        skills: '.github/skills',
                        metaflow: {
                            pluginHosts: ['github-copilot'],
                            minimumMetaflowVersion: '^0.1.0',
                        },
                    },
                    null,
                    2,
                )}\n`,
                'utf-8',
            );

            const result = await maintainCapabilityPluginMetadataInDirectory(tempRoot, {
                disposition: 'audit-standard',
            });
            const plugin = JSON.parse(
                fs.readFileSync(path.join(tempRoot, 'plugin.json'), 'utf-8'),
            ) as Record<string, unknown>;

            assert.strictEqual(result.pluginFormat, 'legacy-host');
            assert.strictEqual('$schema' in plugin, false);
            assert.strictEqual(plugin.skills, '.github/skills');
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('standard-first preflight rejects invalid portable contents without partial writes', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-invalid-v1-'));
        try {
            const descriptorPath = path.join(tempRoot, 'README.md');
            fs.writeFileSync(descriptorPath, '# Invalid portable package\n', 'utf-8');
            const skillRoot = path.join(tempRoot, 'skills', 'invalid-skill');
            fs.mkdirSync(skillRoot, { recursive: true });
            fs.writeFileSync(path.join(skillRoot, 'SKILL.md'), '# Missing frontmatter\n', 'utf-8');

            await assert.rejects(
                maintainCapabilityPluginMetadataInDirectory(tempRoot, {
                    disposition: 'audit-standard',
                }),
                /not losslessly valid in the standard shape/,
            );
            assert.strictEqual(fs.existsSync(path.join(tempRoot, 'plugin.json')), false);
            assert.strictEqual(
                fs.readFileSync(descriptorPath, 'utf-8'),
                '# Invalid portable package\n',
            );
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('maintainCapabilityPluginMetadataInDirectory validates and preserves a strict Agent Plugins v1 package', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-v1-maintain-'));
        try {
            fs.writeFileSync(path.join(tempRoot, 'README.md'), '# Portable Tools\n', 'utf-8');
            const existingRawText = [
                '{',
                '  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",',
                '  "name": "portable.tools",',
                '  "version": "1.0.0",',
                '  "description": "Portable tools"',
                '}',
                '',
            ].join('\n');
            fs.writeFileSync(path.join(tempRoot, 'plugin.json'), existingRawText, 'utf-8');
            const skillRoot = path.join(tempRoot, 'skills', 'portable-tool');
            fs.mkdirSync(skillRoot, { recursive: true });
            fs.writeFileSync(
                path.join(skillRoot, 'SKILL.md'),
                [
                    '---',
                    'name: portable-tool',
                    'description: Use portable tools.',
                    '---',
                    '',
                    '# Portable tool',
                    '',
                ].join('\n'),
                'utf-8',
            );

            const result = await maintainCapabilityPluginMetadataInDirectory(tempRoot);

            assert.strictEqual(result.pluginFormat, 'agent-plugins-v1');
            assert.strictEqual(result.pluginJsonChanged, false);
            assert.strictEqual(result.descriptorChanged, false);
            assert.strictEqual(
                fs.readFileSync(path.join(tempRoot, 'plugin.json'), 'utf-8'),
                existingRawText,
            );
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('maintainCapabilityPluginMetadataInDirectory rejects mixed strict-v1 and host fields without mutation', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-v1-mixed-'));
        try {
            const descriptorText = [
                '---',
                'name: Mixed Plugin',
                'description: Mixed plugin descriptor.',
                '---',
                '',
                '# Mixed Plugin',
                '',
            ].join('\n');
            const pluginText = JSON.stringify(
                {
                    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
                    name: 'mixed.plugin',
                    skills: '.github/skills',
                },
                null,
                2,
            );
            fs.writeFileSync(path.join(tempRoot, 'CAPABILITY.md'), descriptorText, 'utf-8');
            fs.writeFileSync(path.join(tempRoot, 'plugin.json'), pluginText, 'utf-8');

            await assert.rejects(
                maintainCapabilityPluginMetadataInDirectory(tempRoot),
                /mixes Agent Plugins v1 with host-specific fields \(skills\)/,
            );
            assert.strictEqual(
                fs.readFileSync(path.join(tempRoot, 'CAPABILITY.md'), 'utf-8'),
                descriptorText,
            );
            assert.strictEqual(
                fs.readFileSync(path.join(tempRoot, 'plugin.json'), 'utf-8'),
                pluginText,
            );
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('maintainCapabilityPluginMetadataInDirectory keeps README authoring separate from plugin.json maintenance', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-maintain-readme-'));
        try {
            const readmePath = path.join(tempRoot, 'README.md');
            const readmeContent = [
                '---',
                'name: README Package',
                'description: README package description',
                '---',
                '',
                '# README Documentation',
            ].join('\n');
            fs.writeFileSync(readmePath, readmeContent, 'utf-8');

            const result = await maintainCapabilityPluginMetadataInDirectory(tempRoot);

            assert.strictEqual(result.descriptorKind, 'readme');
            assert.strictEqual(path.normalize(result.descriptorPath), path.normalize(readmePath));
            assert.strictEqual(result.descriptorChanged, false);
            assert.strictEqual(result.manifestChanged, false);
            assert.strictEqual(fs.readFileSync(readmePath, 'utf-8'), readmeContent);
            assert.ok(fs.existsSync(result.pluginJsonPath));
            assert.ok(
                !fs.readFileSync(readmePath, 'utf-8').includes('agentPlugin'),
                'README maintenance must not add the legacy agentPlugin field',
            );
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('maintainCapabilityPluginMetadataInDirectory is idempotent when managed fields already exist', async () => {
        const { maintainCapabilityPluginMetadataInDirectory } = loadCommandHandlers();
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-maintain-'));
        try {
            fs.writeFileSync(
                path.join(tempRoot, 'CAPABILITY.md'),
                [
                    '---',
                    'name: Demo Capability',
                    'description: Demo description',
                    'agentPlugin: true',
                    '---',
                ].join('\n'),
                'utf-8',
            );
            for (const componentDirectory of ['agents', 'commands', 'skills', 'instructions']) {
                fs.mkdirSync(path.join(tempRoot, '.github', componentDirectory), {
                    recursive: true,
                });
            }
            fs.writeFileSync(
                path.join(tempRoot, 'plugin.json'),
                JSON.stringify(
                    {
                        name: 'custom-demo-capability',
                        displayName: 'Demo Capability',
                        version: '1.2.3',
                        description: 'Demo capability plugin',
                        keywords: ['existing-topic'],
                        agents: '.github/agents',
                        commands: '.github/commands',
                        skills: '.github/skills',
                        rules: '.github/instructions',
                        metaflow: {
                            pluginHosts: ['github-copilot'],
                            minimumMetaflowVersion: '^0.1.0',
                        },
                    },
                    null,
                    2,
                ) + '\n',
                'utf-8',
            );

            const result = await maintainCapabilityPluginMetadataInDirectory(tempRoot);
            assert.strictEqual(result.manifestChanged, false);
            assert.strictEqual(result.pluginJsonChanged, false);
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('maintainCapabilityPluginMarketplaceInRepo writes .github/plugin/marketplace.json from capability manifests', async () => {
        const { maintainCapabilityPluginMarketplaceInRepo } = loadCommandHandlers();
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-marketplace-'));
        try {
            const firstCapability = path.join(repoRoot, 'capabilities', 'first');
            const secondCapability = path.join(repoRoot, 'capabilities', 'second');
            fs.mkdirSync(firstCapability, { recursive: true });
            fs.mkdirSync(secondCapability, { recursive: true });

            fs.writeFileSync(
                path.join(firstCapability, 'CAPABILITY.md'),
                [
                    '---',
                    'name: First Capability',
                    'description: First description',
                    'agentPlugin: true',
                    '---',
                ].join('\n'),
                'utf-8',
            );
            fs.writeFileSync(
                path.join(secondCapability, 'CAPABILITY.md'),
                [
                    '---',
                    'name: Second Capability',
                    'description: Second description',
                    'agentPlugin: true',
                    '---',
                ].join('\n'),
                'utf-8',
            );
            fs.writeFileSync(
                path.join(firstCapability, 'plugin.json'),
                JSON.stringify(
                    {
                        name: 'example-first',
                        version: '1.2.3',
                        description: 'First plugin description',
                        keywords: ['first-topic', 'first-workflow'],
                        metaflow: {
                            pluginHosts: ['github-copilot'],
                            minimumMetaflowVersion: '^0.1.0',
                        },
                    },
                    null,
                    2,
                ) + '\n',
                'utf-8',
            );
            fs.writeFileSync(
                path.join(secondCapability, 'plugin.json'),
                JSON.stringify(
                    {
                        name: 'example-second',
                        version: '2.3.4',
                        description: 'Second plugin description',
                        keywords: ['second-topic', 'second-workflow'],
                        metaflow: {
                            pluginHosts: ['github-copilot'],
                            minimumMetaflowVersion: '^0.1.0',
                        },
                    },
                    null,
                    2,
                ) + '\n',
                'utf-8',
            );

            const firstRun = await maintainCapabilityPluginMarketplaceInRepo(repoRoot, {
                repoId: 'example-repo',
            });

            assert.strictEqual(firstRun.changed, true);
            assert.strictEqual(firstRun.pluginCount, 2);
            assert.deepStrictEqual(firstRun.warnings, []);

            const marketplace = JSON.parse(fs.readFileSync(firstRun.marketplacePath, 'utf-8')) as {
                name?: string;
                owner?: { name?: string };
                plugins?: Array<{
                    name?: string;
                    source?: string;
                    version?: string;
                    keywords?: string[];
                }>;
            };

            assert.strictEqual(marketplace.name, 'example-repo');
            assert.strictEqual(marketplace.owner?.name, path.basename(repoRoot));
            assert.deepStrictEqual(marketplace.plugins, [
                {
                    name: 'example-first',
                    source: './capabilities/first',
                    description: 'First description',
                    version: '1.2.3',
                    keywords: ['first-topic', 'first-workflow'],
                },
                {
                    name: 'example-second',
                    source: './capabilities/second',
                    description: 'Second description',
                    version: '2.3.4',
                    keywords: ['second-topic', 'second-workflow'],
                },
            ]);

            const staleMarketplace = JSON.parse(
                fs.readFileSync(firstRun.marketplacePath, 'utf-8'),
            ) as { plugins?: Array<Record<string, unknown>> };
            staleMarketplace.plugins?.forEach((plugin) => {
                plugin.keywords = ['stale'];
            });
            fs.writeFileSync(
                firstRun.marketplacePath,
                `${JSON.stringify(staleMarketplace, null, 2)}\n`,
                'utf-8',
            );

            const secondRun = await maintainCapabilityPluginMarketplaceInRepo(repoRoot, {
                repoId: 'example-repo',
            });
            assert.strictEqual(secondRun.changed, true);
            const repairedMarketplace = JSON.parse(
                fs.readFileSync(secondRun.marketplacePath, 'utf-8'),
            ) as { plugins?: Array<{ keywords?: string[] }> };
            assert.deepStrictEqual(
                repairedMarketplace.plugins?.map((plugin) => plugin.keywords),
                [
                    ['first-topic', 'first-workflow'],
                    ['second-topic', 'second-workflow'],
                ],
            );
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    test('maintainAllCapabilityPluginMetadataInRepo updates dirty capabilities and marketplace together', async () => {
        const { maintainAllCapabilityPluginMetadataInRepo } = loadCommandHandlers();
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-maintain-all-'));
        try {
            const firstCapability = path.join(repoRoot, 'capabilities', 'first');
            const secondCapability = path.join(repoRoot, 'capabilities', 'second');
            fs.mkdirSync(firstCapability, { recursive: true });
            fs.mkdirSync(secondCapability, { recursive: true });

            fs.writeFileSync(
                path.join(firstCapability, 'CAPABILITY.md'),
                ['---', 'name: First Capability', 'description: First description', '---'].join(
                    '\n',
                ),
                'utf-8',
            );
            fs.writeFileSync(
                path.join(secondCapability, 'CAPABILITY.md'),
                [
                    '---',
                    'name: Second Capability',
                    'description: Second description',
                    'agentPlugin: true',
                    '---',
                ].join('\n'),
                'utf-8',
            );
            fs.writeFileSync(
                path.join(secondCapability, 'plugin.json'),
                JSON.stringify(
                    {
                        name: 'second-capability',
                        version: '1.0.0',
                        description: 'Second plugin description',
                        metaflow: { pluginHosts: ['github-copilot'] },
                    },
                    null,
                    2,
                ) + '\n',
                'utf-8',
            );

            const result = await maintainAllCapabilityPluginMetadataInRepo(repoRoot, {
                repoId: 'example-repo',
                capabilityDirectoryPaths: [firstCapability],
            });

            assert.strictEqual(result.scannedCount, 1);
            assert.strictEqual(result.changedCount, 1);
            assert.strictEqual(result.unchangedCount, 0);
            assert.strictEqual(result.failureCount, 0);
            assert.strictEqual(result.marketplaceChanged, true);
            assert.strictEqual(result.marketplacePluginCount, 2);
            assert.ok(
                fs
                    .readFileSync(path.join(firstCapability, 'CAPABILITY.md'), 'utf-8')
                    .includes('agentPlugin: true'),
            );
            assert.ok(fs.existsSync(path.join(firstCapability, 'plugin.json')));

            const marketplace = JSON.parse(fs.readFileSync(result.marketplacePath, 'utf-8')) as {
                plugins?: Array<{ name?: string }>;
            };
            assert.deepStrictEqual(
                marketplace.plugins?.map((plugin) => plugin.name),
                ['first', 'second-capability'],
            );
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    test('maintainAllCapabilityPluginMetadataInRepo excludes marketplace plugins from excluded paths', async () => {
        const { maintainAllCapabilityPluginMetadataInRepo } = loadCommandHandlers();
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-excludes-'));
        try {
            const publicCapability = path.join(repoRoot, 'capabilities', 'public');
            const privateCapability = path.join(repoRoot, 'capabilities', 'private');
            fs.mkdirSync(publicCapability, { recursive: true });
            fs.mkdirSync(privateCapability, { recursive: true });

            for (const [capabilityRoot, name] of [
                [publicCapability, 'Public Capability'],
                [privateCapability, 'Private Capability'],
            ] as const) {
                fs.writeFileSync(
                    path.join(capabilityRoot, 'CAPABILITY.md'),
                    [
                        '---',
                        `name: ${name}`,
                        'description: Test capability',
                        'agentPlugin: true',
                        '---',
                    ].join('\n'),
                    'utf-8',
                );
                fs.writeFileSync(
                    path.join(capabilityRoot, 'plugin.json'),
                    JSON.stringify(
                        {
                            name: name.toLowerCase().replace(/\s+/g, '-'),
                            version: '1.0.0',
                            description: 'Test plugin',
                            metaflow: { pluginHosts: ['github-copilot'] },
                        },
                        null,
                        2,
                    ) + '\n',
                    'utf-8',
                );
            }

            const result = await maintainAllCapabilityPluginMetadataInRepo(repoRoot, {
                repoId: 'example-repo',
                excludePatterns: ['capabilities/private'],
            });

            assert.strictEqual(result.marketplacePluginCount, 1);
            const marketplace = JSON.parse(fs.readFileSync(result.marketplacePath, 'utf-8')) as {
                plugins?: Array<{ name?: string }>;
            };
            assert.deepStrictEqual(
                marketplace.plugins?.map((plugin) => plugin.name),
                ['public-capability'],
            );
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    test('maintainAllCapabilityPluginMetadataInRepo ignores grouping folders and repo-root metadata without CAPABILITY.md', async () => {
        const { maintainAllCapabilityPluginMetadataInRepo } = loadCommandHandlers();
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-plugin-grouping-'));
        try {
            fs.mkdirSync(path.join(repoRoot, '.github', 'instructions'), { recursive: true });
            fs.writeFileSync(
                path.join(repoRoot, '.github', 'instructions', 'root.instructions.md'),
                'root instructions\n',
                'utf-8',
            );

            const groupingDir = path.join(repoRoot, 'capabilities', 'group');
            const firstCapability = path.join(groupingDir, 'first');
            const secondCapability = path.join(groupingDir, 'second');
            fs.mkdirSync(firstCapability, { recursive: true });
            fs.mkdirSync(secondCapability, { recursive: true });

            for (const [capabilityRoot, name] of [
                [firstCapability, 'First Capability'],
                [secondCapability, 'Second Capability'],
            ] as const) {
                fs.writeFileSync(
                    path.join(capabilityRoot, 'CAPABILITY.md'),
                    [
                        '---',
                        `name: ${name}`,
                        'description: Test capability',
                        'agentPlugin: true',
                        '---',
                    ].join('\n'),
                    'utf-8',
                );
            }

            const result = await maintainAllCapabilityPluginMetadataInRepo(repoRoot, {
                repoId: 'example-repo',
            });

            assert.strictEqual(result.scannedCount, 2);
            assert.strictEqual(result.failureCount, 0);
            assert.deepStrictEqual(result.changedCapabilities, [
                'capabilities/group/first',
                'capabilities/group/second',
            ]);

            const marketplace = JSON.parse(fs.readFileSync(result.marketplacePath, 'utf-8')) as {
                plugins?: Array<{ source?: string }>;
            };
            assert.deepStrictEqual(
                marketplace.plugins?.map((plugin) => plugin.source),
                ['./capabilities/group/first', './capabilities/group/second'],
            );
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });
});
