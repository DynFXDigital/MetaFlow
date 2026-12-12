import * as assert from 'assert';

const EXTENSION_VERSION = 'test-version-1';

type RegisteredCommand = (...args: unknown[]) => Promise<unknown> | unknown;

type ExecuteRecord = {
    command: string;
    args: unknown[];
    inProgress: boolean;
};

type HarnessLayerSource = {
    repoId: string;
    path: string;
    enabled?: boolean;
};

type HarnessCapability = {
    path: string;
    enabled?: boolean;
};

type HarnessMetadataRepo = {
    id: string;
    localPath: string;
    enabled?: boolean;
    capabilities?: HarnessCapability[];
};

type HarnessConfig = {
    metadataRepos?: HarnessMetadataRepo[];
    layerSources?: HarnessLayerSource[];
    activeProfile?: string;
};

class MockEventEmitter {
    public fireCount = 0;

    public event = (): { dispose: () => void } => ({
        dispose: () => {},
    });

    public fire(): void {
        this.fireCount += 1;
    }

    public dispose(): void {}
}

function createCommandHandlersHarness(initResult: boolean) {
    const registeredCommands = new Map<string, RegisteredCommand>();
    const executedCommands: ExecuteRecord[] = [];
    const progressTitles: string[] = [];
    const informationMessages: string[] = [];
    let progressDepth = 0;
    const informationMessageResponses: unknown[] = [];
    const workspaceStateStore = new Map<string, unknown>();

    const workspaceFolder = {
        uri: {
            fsPath: 'C:/workspace/project',
            scheme: 'file',
        },
        name: 'project',
        index: 0,
    };

    const watcher = {
        onDidCreate: () => ({ dispose: () => {} }),
        onDidChange: () => ({ dispose: () => {} }),
        onDidDelete: () => ({ dispose: () => {} }),
        dispose: () => {},
    };

    const mockVscode = {
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: {
            Global: 1,
            Workspace: 2,
            WorkspaceFolder: 3,
        },
        ExtensionMode: { Test: 3 },
        TreeItemCheckboxState: {
            Checked: 1,
            Unchecked: 0,
        },
        EventEmitter: MockEventEmitter,
        window: {
            activeTextEditor: undefined,
            showWarningMessage: async () => undefined,
            showWorkspaceFolderPick: async () => workspaceFolder,
            showErrorMessage: () => undefined,
            showInformationMessage: async (message: string) => {
                informationMessages.push(message);
                return informationMessageResponses.shift();
            },
            withProgress: async (options: { title?: string }, task: () => Promise<unknown>) => {
                progressTitles.push(options.title ?? '');
                progressDepth += 1;
                try {
                    return await task();
                } finally {
                    progressDepth -= 1;
                }
            },
        },
        commands: {
            registerCommand: (command: string, callback: RegisteredCommand) => {
                registeredCommands.set(command, callback);
                return { dispose: () => {} };
            },
            executeCommand: async (command: string, ...args: unknown[]) => {
                executedCommands.push({ command, args, inProgress: progressDepth > 0 });
                return undefined;
            },
        },
        workspace: {
            workspaceFolders: [workspaceFolder],
            getConfiguration: () => ({
                get: (_key: string, defaultValue: unknown) => defaultValue,
                update: async () => {},
                inspect: () => ({ workspaceFolderValue: undefined }),
            }),
            createFileSystemWatcher: () => watcher,
        },
        Uri: {
            file: (fsPath: string) => ({ fsPath, scheme: 'file' }),
        },
    };

    const mockEngine = {
        loadConfig: () => ({ ok: false, errors: [], configPath: undefined }),
        resolveLayers: () => [],
        detectSurfacedFileConflicts: () => [],
        formatSurfacedFileConflictMessage: () => '',
        loadCapabilityManifestForLayer: () => undefined,
        loadRepoManifestForRoot: () => undefined,
        discoverLayersInRepo: () => [],
        buildEffectiveFileMap: () => new Map(),
        resolvePathFromWorkspace: (_root: string, localPath: string) => localPath,
        applyProfile: (files: unknown[]) => files,
        classifyFiles: () => [],
        apply: () => ({ written: [], skipped: [], removed: [], warnings: [] }),
        clean: () => ({ written: [], skipped: [], removed: [], warnings: [] }),
        preview: () => [],
        computeSettingsEntries: () => [],
        computeSettingsKeysToRemove: () => [],
        checkAllDrift: () => [],
        loadManagedState: () => ({ files: {}, lastApply: undefined }),
        toAuthoredConfig: (config: unknown) => config,
    };

    const moduleInternals = require('module') as {
        _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown;
    };
    const originalLoad = moduleInternals._load;

    moduleInternals._load = function patchedLoad(
        request: string,
        parent: NodeModule | null,
        isMain: boolean,
    ): unknown {
        if (request === 'vscode') {
            return mockVscode;
        }
        if (request === '@metaflow/engine') {
            return mockEngine;
        }
        if (
            request === '../diagnostics/configDiagnostics' ||
            request.endsWith('/diagnostics/configDiagnostics')
        ) {
            return {
                publishConfigDiagnostics: () => {},
                clearDiagnostics: () => {},
            };
        }
        if (request === '../views/outputChannel' || request.endsWith('/views/outputChannel')) {
            return {
                logInfo: () => {},
                logDebug: () => {},
                logWarn: () => {},
                logError: () => {},
                showOutputChannel: () => {},
            };
        }
        if (request === '../views/statusBar' || request.endsWith('/views/statusBar')) {
            return { updateStatusBar: () => {} };
        }
        if (request === './initConfig' || request.endsWith('/commands/initConfig')) {
            return {
                initConfig: async () => initResult,
                resolveSourceSelection: async () => undefined,
                InitSourceMode: {},
            };
        }
        if (
            request === './workspaceSelection' ||
            request.endsWith('/commands/workspaceSelection')
        ) {
            return {
                pickWorkspaceFolder: (folders: (typeof workspaceFolder)[]) => folders[0],
            };
        }
        if (
            request === './capabilityWarnings' ||
            request.endsWith('/commands/capabilityWarnings')
        ) {
            return { formatCapabilityWarningMessage: () => '' };
        }
        if (request === './commandHelpers' || request.endsWith('/commands/commandHelpers')) {
            return {
                isInjectionMode: () => true,
                deriveRepoDisplayName: () => 'Primary',
                deriveRepoId: () => 'primary',
                ensureMultiRepoConfig: (config: unknown) => config,
                extractLayerIndex: () => undefined,
                extractLayerPath: (arg: unknown) =>
                    typeof (arg as { layerPath?: unknown } | undefined)?.layerPath === 'string'
                        ? ((arg as { layerPath: string }).layerPath as string)
                        : undefined,
                extractLayerCheckedState: (arg: unknown) =>
                    typeof (arg as { checked?: unknown } | undefined)?.checked === 'boolean'
                        ? ((arg as { checked: boolean }).checked as boolean)
                        : undefined,
                extractRepoId: (arg: unknown) =>
                    typeof (arg as { repoId?: unknown } | undefined)?.repoId === 'string'
                        ? ((arg as { repoId: string }).repoId as string)
                        : undefined,
                extractRepoScopeOptions: () => ({}),
                extractRefreshCommandOptions: (arg: unknown) => arg ?? {},
                extractApplyCommandOptions: (arg: unknown) => arg ?? {},
                readManagedViewsState: () => ({
                    filesViewMode: 'unified',
                    layersViewMode: 'tree',
                }),
                writeManagedViewsState: () => ({
                    filesViewMode: 'unified',
                    layersViewMode: 'tree',
                }),
                normalizeFilesViewMode: () => 'unified',
                normalizeLayersViewMode: () => 'flat',
                normalizeAiMetadataAutoApplyMode: () => 'off',
                normalizeAndDeduplicateLayerPaths: () => false,
                pruneStaleLayerSources: () => [],
                projectConfigForProfile: (config: unknown) => config,
            };
        }
        if (request === './starterMetadata' || request.endsWith('/commands/starterMetadata')) {
            return {
                ensureMetaFlowAiMetadataCache: async () => undefined,
                scaffoldMetaFlowAiMetadata: async () => [],
            };
        }
        if (request === './repoSyncStatus' || request.endsWith('/commands/repoSyncStatus')) {
            return {
                checkRepoSyncStatus: async () => ({ kind: 'nonGit', reason: 'not a git repo' }),
                pullRepositoryFastForward: async () => ({ ok: true, message: 'ok' }),
                isLocalGitRepositoryRoot: async () => false,
                runGitCommand: async () => ({ stdout: '', stderr: '' }),
                RepoSyncStatus: {},
            };
        }
        if (request === './capabilityDetails' || request.endsWith('/commands/capabilityDetails')) {
            return {
                loadCapabilityDetailModel: () => undefined,
                resolveCapabilityDetailTarget: () => undefined,
            };
        }
        if (request === '../builtInCapability' || request.endsWith('/builtInCapability')) {
            return {
                BUILT_IN_CAPABILITY_LAYER_PATH: '.',
                BUILT_IN_CAPABILITY_REPO_ID: 'metaflow.builtin',
                BUILT_IN_CAPABILITY_STATE_KEY: 'metaflow.builtin.state',
                isBuiltInCapabilityActive: (state: {
                    enabled: boolean;
                    synchronizedFiles: string[];
                }) => state.enabled || state.synchronizedFiles.length > 0,
                isBuiltInCapabilityEnabled: (state: { enabled: boolean }) => state.enabled,
                readBuiltInCapabilityRuntimeState: () => {
                    const payload = workspaceStateStore.get('metaflow.builtin.state') as
                        | {
                              enabled?: boolean;
                              layerEnabled?: boolean;
                              layerStates?: Record<string, boolean>;
                              synchronizedFiles?: string[];
                              injection?: Record<string, string>;
                          }
                        | undefined;

                    return {
                        enabled: payload?.enabled ?? false,
                        layerEnabled: payload?.layerEnabled ?? true,
                        layerStates: payload?.layerStates ?? {},
                        synchronizedFiles: payload?.synchronizedFiles ?? [],
                        injection: payload?.injection,
                        sourceRoot: 'C:/extension/assets/metaflow-ai-metadata',
                        sourceId: 'dynfxdigital.metaflow-ai',
                        sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
                    };
                },
                normalizeBuiltInLayerPath: (layerPath: string) => layerPath || '.',
                resolveBuiltInCapabilityDisplayName: () => 'MetaFlow: AI Metadata Overlay',
                resolveBuiltInLayerEnabled: (
                    state: {
                        layerEnabled: boolean;
                        layerStates?: Record<string, boolean>;
                    },
                    layerPath: string,
                ) => state.layerStates?.[layerPath] ?? (layerPath === '.' ? state.layerEnabled : true),
                sanitizeBuiltInLayerStates: (value: Record<string, boolean> | undefined) =>
                    value ?? {},
                sanitizeBuiltInInjectionConfig: (
                    value: Record<string, string> | undefined,
                ) => value,
                sanitizeSynchronizedFiles: (files: string[]) => files,
            };
        }
        if (
            request === '../views/capabilityDetailsPanel' ||
            request.endsWith('/views/capabilityDetailsPanel')
        ) {
            return { CapabilityDetailsPanelManager: class {} };
        }
        if (
            request === './settingsTargetHelpers' ||
            request.endsWith('/commands/settingsTargetHelpers')
        ) {
            return {
                mergeSettingsValue: (_existing: unknown, nextValue: unknown) => nextValue,
                removeSettingsEntries: async () => {},
                resolveTarget: () => ({ requested: 'workspace', effective: 'workspace' }),
            };
        }

        return originalLoad.call(this, request, parent, isMain);
    };

    const targetPath = require.resolve('../../commands/commandHandlers');
    delete require.cache[targetPath];

    try {
        const module = require(targetPath) as {
            createState: () => {
                config?: HarnessConfig;
                onDidChange: MockEventEmitter;
                isLoading: boolean;
                isApplying: boolean;
                suppressConfigWatcherUntil: number;
                effectiveFiles: unknown[];
                capabilityByLayer: Record<string, unknown>;
                repoMetadataById: Record<string, unknown>;
                capabilityWarnings: string[];
                repoSyncByRepoId: Record<string, unknown>;
                builtInCapability: {
                    enabled: boolean;
                    layerEnabled: boolean;
                    synchronizedFiles: string[];
                    sourceRoot?: string;
                    sourceId: string;
                    sourceDisplayName: string;
                };
            };
            registerCommands: (
                context: { subscriptions: Array<{ dispose: () => void }> } & Record<
                    string,
                    unknown
                >,
                state: ReturnType<typeof module.createState>,
                diagnosticCollection: unknown,
                capabilityDetailsPanel: unknown,
            ) => void;
        };

        const state = module.createState();
        const context = {
            subscriptions: [] as Array<{ dispose: () => void }>,
            workspaceState: {
                get: (key: string) => workspaceStateStore.get(key),
                update: async (key: string, value: unknown) => {
                    workspaceStateStore.set(key, value);
                },
            },
            globalStorageUri: {
                fsPath: 'C:/global-storage',
                scheme: 'file',
            },
            extensionPath: 'C:/extension',
            extension: {
                id: 'dynfxdigital.metaflow-ai',
                packageJSON: {
                    displayName: 'MetaFlow: AI Metadata Overlay',
                    version: EXTENSION_VERSION,
                },
            },
        };

        module.registerCommands(
            context,
            state,
            { clear: () => {}, delete: () => {}, set: () => {}, dispose: () => {} },
            {
                getCurrentRequest: () => undefined,
                getSnapshot: () => undefined,
                updateEnabledState: () => undefined,
                update: () => {},
                show: () => undefined,
            },
        );

        return {
            registeredCommands,
            executedCommands,
            progressTitles,
            informationMessages,
            informationMessageResponses,
            workspaceStateStore,
            state,
            dispose: () => {
                moduleInternals._load = originalLoad;
                delete require.cache[targetPath];
            },
        };
    } catch (error) {
        moduleInternals._load = originalLoad;
        delete require.cache[targetPath];
        throw error;
    }
}

suite('Command Handlers initConfig command', () => {
    test('refreshes, auto-enables built-in plugin-first defaults, and runs promotion after initialization succeeds', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.initConfig');
            assert.ok(callback, 'metaflow.initConfig command should be registered');

            await callback!();

            assert.deepStrictEqual(harness.progressTitles, [
                'MetaFlow: Initializing configuration…',
            ]);
            assert.deepStrictEqual(
                harness.executedCommands.map((entry) => ({
                    command: entry.command,
                    args: entry.args,
                    inProgress: entry.inProgress,
                })),
                [
                    {
                        command: 'metaflow.refresh',
                        args: [{ skipRepoSync: true }],
                        inProgress: true,
                    },
                    {
                        command: 'metaflow.offerGitRemotePromotion',
                        args: [],
                        inProgress: false,
                    },
                    {
                        command: 'metaflow.offerGitIgnoreStateConfiguration',
                        args: [],
                        inProgress: false,
                    },
                ],
            );
            assert.deepStrictEqual(harness.informationMessages, [
                'MetaFlow: Built-in MetaFlow capability enabled automatically (plugin-first defaults).',
            ]);
            assert.deepStrictEqual(harness.workspaceStateStore.get('metaflow.builtin.state'), {
                enabled: true,
                layerEnabled: true,
                disabledByUser: false,
                synchronizedFiles: [],
                layerStates: {},
            });
        } finally {
            harness.dispose();
        }
    });

    test('continues initialization without re-enabling built-in capability when it is already active', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.initConfig');
            assert.ok(callback, 'metaflow.initConfig command should be registered');
            harness.workspaceStateStore.set('metaflow.builtin.state', {
                enabled: true,
                layerEnabled: true,
                disabledByUser: false,
                synchronizedFiles: [],
                layerStates: {},
            });

            await callback!();

            assert.deepStrictEqual(harness.progressTitles, [
                'MetaFlow: Initializing configuration…',
            ]);
            assert.deepStrictEqual(
                harness.executedCommands.map((entry) => ({
                    command: entry.command,
                    args: entry.args,
                    inProgress: entry.inProgress,
                })),
                [
                    {
                        command: 'metaflow.refresh',
                        args: [{ skipRepoSync: true }],
                        inProgress: true,
                    },
                    {
                        command: 'metaflow.offerGitRemotePromotion',
                        args: [],
                        inProgress: false,
                    },
                    {
                        command: 'metaflow.offerGitIgnoreStateConfiguration',
                        args: [],
                        inProgress: false,
                    },
                ],
            );
            assert.deepStrictEqual(harness.informationMessages, []);
        } finally {
            harness.dispose();
        }
    });

    test('does not refresh when initialization is canceled', async () => {
        const harness = createCommandHandlersHarness(false);

        try {
            const callback = harness.registeredCommands.get('metaflow.initConfig');
            assert.ok(callback, 'metaflow.initConfig command should be registered');

            await callback!();

            assert.deepStrictEqual(harness.progressTitles, []);
            assert.deepStrictEqual(harness.executedCommands, []);
        } finally {
            harness.dispose();
        }
    });

    test('refresh skips tree invalidation when requested', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.refresh');
            assert.ok(callback, 'metaflow.refresh command should be registered');

            await callback!({ skipLoadingState: true, skipStateChangeEvent: true });

            assert.strictEqual(
                harness.state.onDidChange.fireCount,
                0,
                'checkbox refreshes should be able to update state without immediately redrawing the tree',
            );
        } finally {
            harness.dispose();
        }
    });

    test('toggleRepoSource toggles the built-in MetaFlow repo through workspace state and refreshes', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.toggleRepoSource');
            assert.ok(callback, 'metaflow.toggleRepoSource command should be registered');

            harness.state.builtInCapability = {
                enabled: true,
                layerEnabled: true,
                layerStates: {
                    'capabilities/metadata-authoring/github-copilot-metadata-authoring': false,
                },
                synchronizedFiles: [],
                sourceRoot: 'C:/extension/assets/metaflow-ai-metadata',
                sourceId: 'dynfxdigital.metaflow-ai',
                sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
            } as typeof harness.state.builtInCapability & {
                layerStates: Record<string, boolean>;
            };

            await callback!({ repoId: 'metaflow.builtin', checked: false });

            assert.deepStrictEqual(
                harness.workspaceStateStore.get('metaflow.builtin.state'),
                {
                    enabled: false,
                    layerEnabled: true,
                    disabledByUser: true,
                    layerStates: {
                        'capabilities/metadata-authoring/github-copilot-metadata-authoring': false,
                    },
                    synchronizedFiles: [],
                },
                'built-in repo toggle should persist repo-level disabled state without discarding layer selections',
            );
            assert.deepStrictEqual(
                harness.executedCommands.map((entry) => ({
                    command: entry.command,
                    args: entry.args,
                })),
                [
                    {
                        command: 'metaflow.refresh',
                        args: [
                            {
                                selectionOnly: true,
                                skipRepoSync: true,
                                skipConfigMaintenance: true,
                                skipLoadingState: true,
                            },
                        ],
                    },
                ],
            );
        } finally {
            harness.dispose();
        }
    });

    test('toggleLayer disables the built-in root capability through workspace state and refreshes', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.toggleLayer');
            assert.ok(callback, 'metaflow.toggleLayer command should be registered');

            harness.state.builtInCapability = {
                enabled: true,
                layerEnabled: true,
                layerStates: {
                    'capabilities/metadata-authoring/github-copilot-metadata-authoring': false,
                },
                synchronizedFiles: [],
                sourceRoot: 'C:/extension/assets/metaflow-ai-metadata',
                sourceId: 'dynfxdigital.metaflow-ai',
                sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
            } as typeof harness.state.builtInCapability & {
                layerStates: Record<string, boolean>;
            };

            await callback!({
                repoId: 'metaflow.builtin',
                layerPath: '.',
                checked: false,
            });

            assert.deepStrictEqual(
                harness.workspaceStateStore.get('metaflow.builtin.state'),
                {
                    enabled: true,
                    layerEnabled: false,
                    disabledByUser: undefined,
                    layerStates: {
                        'capabilities/metadata-authoring/github-copilot-metadata-authoring': false,
                    },
                    synchronizedFiles: [],
                },
                'built-in root layer toggle should disable only the root layer and preserve nested selections',
            );
            assert.deepStrictEqual(
                harness.executedCommands.map((entry) => ({
                    command: entry.command,
                    args: entry.args,
                })),
                [
                    {
                        command: 'metaflow.refresh',
                        args: [
                            {
                                selectionOnly: true,
                                skipRepoSync: true,
                                skipConfigMaintenance: true,
                                skipLoadingState: true,
                            },
                        ],
                    },
                ],
            );
        } finally {
            harness.dispose();
        }
    });

    test('toggleLayer disables the built-in source when the event omits the root layer path', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.toggleLayer');
            assert.ok(callback, 'metaflow.toggleLayer command should be registered');

            harness.state.builtInCapability = {
                enabled: true,
                layerEnabled: true,
                layerStates: {
                    'capabilities/metadata-authoring/github-copilot-metadata-authoring': false,
                },
                synchronizedFiles: [],
                sourceRoot: 'C:/extension/assets/metaflow-ai-metadata',
                sourceId: 'dynfxdigital.metaflow-ai',
                sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
            } as typeof harness.state.builtInCapability & {
                layerStates: Record<string, boolean>;
            };

            await callback!({
                repoId: 'metaflow.builtin',
                checked: false,
            });

            assert.deepStrictEqual(
                harness.workspaceStateStore.get('metaflow.builtin.state'),
                {
                    enabled: true,
                    layerEnabled: false,
                    disabledByUser: undefined,
                    layerStates: {
                        'capabilities/metadata-authoring/github-copilot-metadata-authoring': false,
                    },
                    synchronizedFiles: [],
                },
                'built-in fallback toggle should still disable only the root layer when layerPath is omitted',
            );
        } finally {
            harness.dispose();
        }
    });

    test('toggleLayer can re-enable a nested built-in capability while the MetaFlow capability is disabled', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.toggleLayer');
            assert.ok(callback, 'metaflow.toggleLayer command should be registered');

            const githubAuthoringPath =
                'capabilities/metadata-authoring/github-copilot-metadata-authoring';
            harness.state.builtInCapability = {
                enabled: true,
                layerEnabled: false,
                    layerStates: { [githubAuthoringPath]: false },
                synchronizedFiles: [],
                sourceRoot: 'C:/extension/assets/metaflow-ai-metadata',
                sourceId: 'dynfxdigital.metaflow-ai',
                sourceDisplayName: 'MetaFlow: AI Metadata Overlay',
            } as typeof harness.state.builtInCapability & {
                layerStates: Record<string, boolean>;
            };

            await callback!({
                repoId: 'metaflow.builtin',
                layerPath: githubAuthoringPath,
                checked: true,
            });

            assert.deepStrictEqual(
                harness.workspaceStateStore.get('metaflow.builtin.state'),
                {
                    enabled: true,
                    layerEnabled: false,
                    disabledByUser: undefined,
                    layerStates: {},
                    synchronizedFiles: [],
                },
                'nested built-in capability toggle should persist independently of the MetaFlow root capability',
            );
        } finally {
            harness.dispose();
        }
    });

    test('toggleLayer skips the immediate refresh when deferRefresh is requested', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.toggleLayer');
            assert.ok(callback, 'metaflow.toggleLayer command should be registered');

            harness.state.config = {
                metadataRepos: [
                    {
                        id: 'primary',
                        localPath: 'C:/repo',
                        enabled: true,
                        capabilities: [{ path: 'capabilities/planning', enabled: true }],
                    },
                ],
                layerSources: [{ repoId: 'primary', path: 'capabilities/planning', enabled: true }],
            } as NonNullable<typeof harness.state.config>;

            await callback!({
                layerIndex: 0,
                repoId: 'primary',
                layerPath: 'capabilities/planning',
                checked: false,
                deferRefresh: true,
            });

            assert.strictEqual(
                harness.state.config.layerSources?.[0]?.enabled,
                false,
                'deferred layer toggles should still update in-memory config state',
            );
            assert.deepStrictEqual(
                harness.executedCommands.map((entry) => entry.command),
                [],
                'deferred layer toggles should not execute an immediate refresh',
            );
        } finally {
            harness.dispose();
        }
    });

    test('toggleLayerBranch skips the immediate refresh when deferRefresh is requested', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.toggleLayerBranch');
            assert.ok(callback, 'metaflow.toggleLayerBranch command should be registered');

            harness.state.config = {
                metadataRepos: [
                    {
                        id: 'primary',
                        localPath: 'C:/repo',
                        enabled: true,
                        capabilities: [
                            { path: 'capabilities/planning/one', enabled: true },
                            { path: 'capabilities/planning/two', enabled: true },
                        ],
                    },
                ],
                layerSources: [
                    { repoId: 'primary', path: 'capabilities/planning/one', enabled: true },
                    { repoId: 'primary', path: 'capabilities/planning/two', enabled: true },
                ],
            } as NonNullable<typeof harness.state.config>;

            await callback!({
                repoId: 'primary',
                layerPath: 'capabilities/planning',
                checked: false,
                deferRefresh: true,
            });

            assert.deepStrictEqual(
                harness.state.config.layerSources?.map((layer) => layer.enabled),
                [false, false],
                'deferred branch toggles should still update matching in-memory layers',
            );
            assert.deepStrictEqual(
                harness.executedCommands.map((entry) => entry.command),
                [],
                'deferred branch toggles should not execute an immediate refresh',
            );
        } finally {
            harness.dispose();
        }
    });

    test('toggleRepoSource skips the immediate refresh when deferRefresh is requested', async () => {
        const harness = createCommandHandlersHarness(true);

        try {
            const callback = harness.registeredCommands.get('metaflow.toggleRepoSource');
            assert.ok(callback, 'metaflow.toggleRepoSource command should be registered');

            harness.state.config = {
                metadataRepos: [{ id: 'primary', localPath: 'C:/repo', enabled: true }],
                layerSources: [],
            } as NonNullable<typeof harness.state.config>;

            await callback!({
                repoId: 'primary',
                checked: false,
                deferRefresh: true,
            });

            assert.strictEqual(
                harness.state.config.metadataRepos?.[0]?.enabled,
                false,
                'deferred repo toggles should still update in-memory repo state',
            );
            assert.deepStrictEqual(
                harness.executedCommands.map((entry) => entry.command),
                [],
                'deferred repo toggles should not execute an immediate refresh',
            );
        } finally {
            harness.dispose();
        }
    });
});
