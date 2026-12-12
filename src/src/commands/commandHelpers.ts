import * as fs from 'fs';
import * as path from 'path';
import {
    CURRENT_CONFIG_COMPATIBILITY_VERSION,
    getAgentPluginExtensionOwner,
    isMarketplaceRepositoryRoot,
    loadManagedState,
    saveManagedState,
    resolvePathFromWorkspace,
} from '@metaflow/engine';
import type {
    AgentPluginDisposition,
    LayerSource,
    MetaFlowConfig,
    ProfileConfig,
    ProfileLayerOverride,
} from '@metaflow/engine';

export interface RefreshCommandOptions {
    /** Recompute selection-dependent state using the existing repository catalog. */
    selectionOnly?: boolean;
    skipAutoApply?: boolean;
    skipBuiltInAutoApply?: boolean;
    skipConfigMaintenance?: boolean;
    skipRepoSync?: boolean;
    skipSettingsInjection?: boolean;
    skipLoadingState?: boolean;
    skipStateChangeEvent?: boolean;
    preferStateConfig?: boolean;
    nonInteractive?: boolean;
    forceDiscovery?: boolean;
    forceDiscoveryRepoId?: string;
}

export interface ApplyCommandOptions {
    skipRefresh?: boolean;
    markApply?: boolean;
}

export interface RepoScopeOptions {
    repoId?: string;
    allRepos?: boolean;
    silent?: boolean;
}

export type AiMetadataAutoApplyMode = boolean;

export type FilesViewMode = 'unified' | 'repoTree';
export type LayersViewMode = 'flat' | 'tree';

export const DEFAULT_FILES_VIEW_MODE: FilesViewMode = 'unified';
export const DEFAULT_LAYERS_VIEW_MODE: LayersViewMode = 'tree';

export interface ManagedViewsState {
    filesViewMode: FilesViewMode;
    layersViewMode: LayersViewMode;
}

export const DEFAULT_PROFILE_ID = 'default';

export const AGENT_PLUGIN_DISPOSITIONS: readonly AgentPluginDisposition[] = [
    'compatibility',
    'prefer-standard',
    'audit-standard',
];

function toSlug(value: string): string {
    const trimmed = value.trim().replace(/\/$/, '').toLowerCase();
    return trimmed.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'source';
}

export function isInjectionMode(value: unknown): value is 'settings' | 'synchronize' | 'plugin' {
    return value === 'settings' || value === 'synchronize' || value === 'plugin';
}

export function deriveRepoId(
    sourceLocalPath: string,
    sourceUrl: string | undefined,
    existingRepoIds: Set<string>,
): string {
    const base = toSlug(deriveRepoDisplayName(sourceLocalPath, sourceUrl));

    let candidate = base;
    let suffix = 2;
    while (existingRepoIds.has(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
    return candidate;
}

export function deriveRepoDisplayName(
    sourceLocalPath: string,
    sourceUrl: string | undefined,
): string {
    const trimmedUrl = sourceUrl?.trim().replace(/[\\/]+$/, '');
    if (trimmedUrl) {
        const scpPath = trimmedUrl.match(/^[^/]+@[^:]+:(.+)$/)?.[1];
        const normalizedUrlPath = (scpPath ?? trimmedUrl).replace(/\\/g, '/');
        const urlName = normalizedUrlPath
            .split('/')
            .filter(Boolean)
            .pop()
            ?.split(/[?#]/, 1)[0]
            .replace(/\.git$/i, '');
        if (urlName?.trim()) {
            return urlName.trim();
        }
        return 'source';
    }

    const trimmedPath = sourceLocalPath.trim().replace(/[\\/]+$/, '');
    return path.basename(trimmedPath).trim() || 'source';
}

export function ensureMultiRepoConfig(config: MetaFlowConfig): {
    metadataRepos: NonNullable<MetaFlowConfig['metadataRepos']>;
    layerSources: NonNullable<MetaFlowConfig['layerSources']>;
} {
    if (config.metadataRepos && config.layerSources) {
        return {
            metadataRepos: config.metadataRepos,
            layerSources: config.layerSources,
        };
    }

    if (config.metadataRepos) {
        const references = new Set<string>();
        for (const profile of Object.values(config.profiles ?? {})) {
            for (const reference of profile.enabledCapabilities ?? []) {
                references.add(reference);
            }
        }
        config.layerSources = config.metadataRepos.flatMap((repo) => [
            ...(repo.capabilities ?? []).map((capability) => ({
                repoId: repo.id,
                path: capability.path,
                ...(capability.enabled !== undefined ? { enabled: capability.enabled } : {}),
            })),
            ...Array.from(references)
                .filter((reference) => reference.startsWith(`${repo.id}:`))
                .map((reference) => ({
                    repoId: repo.id,
                    path: reference.slice(repo.id.length + 1),
                })),
        ]);

        return {
            metadataRepos: config.metadataRepos,
            layerSources: config.layerSources,
        };
    }

    if (!config.metadataRepo || !config.layers) {
        throw new Error('Cannot convert config to multi-repo mode: metadataRepo/layers not found.');
    }

    config.metadataRepos = [
        {
            id: 'primary',
            ...config.metadataRepo,
            enabled: true,
            capabilities: config.layers.map((layerPath) => ({
                path: layerPath,
                enabled: true,
            })),
        },
    ];
    config.layerSources = config.layers.map((layerPath) => ({
        repoId: 'primary',
        path: layerPath,
        enabled: true,
    }));

    delete config.metadataRepo;
    delete config.layers;

    return {
        metadataRepos: config.metadataRepos,
        layerSources: config.layerSources,
    };
}

export function extractLayerIndex(arg: unknown): number | undefined {
    if (typeof arg === 'number') {
        return arg;
    }
    if (typeof arg === 'object' && arg !== null && 'layerIndex' in arg) {
        const layerIndex = (arg as { layerIndex?: unknown }).layerIndex;
        return typeof layerIndex === 'number' ? layerIndex : undefined;
    }
    return undefined;
}

export function extractLayerCheckedState(arg: unknown): boolean | undefined {
    if (typeof arg === 'object' && arg !== null && 'checked' in arg) {
        const checked = (arg as { checked?: unknown }).checked;
        return typeof checked === 'boolean' ? checked : undefined;
    }
    return undefined;
}

function parseLayerTreeItemId(arg: unknown): {
    repoId?: string;
    layerPath?: string;
} {
    if (typeof arg !== 'object' || arg === null || !('id' in arg)) {
        return {};
    }

    const id = (arg as { id?: unknown }).id;
    if (typeof id !== 'string') {
        return {};
    }

    const segments = id.split(':');
    if (segments.length < 4) {
        return {};
    }

    const [, kind, repoId, ...rest] = segments;
    if (
        (kind !== 'folder' && kind !== 'layer' && kind !== 'artifact') ||
        typeof repoId !== 'string' ||
        rest.length === 0
    ) {
        return {};
    }

    const layerPathSegments = kind === 'artifact' ? rest.slice(0, -1) : rest;
    const layerPath = layerPathSegments.join(':').trim();

    return {
        repoId: repoId.trim() || undefined,
        layerPath: layerPath || undefined,
    };
}

export function extractLayerPath(arg: unknown): string | undefined {
    if (typeof arg === 'object' && arg !== null && 'layerPath' in arg) {
        const layerPath = (arg as { layerPath?: unknown }).layerPath;
        return typeof layerPath === 'string' ? layerPath : undefined;
    }

    if (typeof arg === 'object' && arg !== null && 'pathKey' in arg) {
        const pathKey = (arg as { pathKey?: unknown }).pathKey;
        if (typeof pathKey === 'string') {
            return pathKey;
        }
    }

    return parseLayerTreeItemId(arg).layerPath;
}

export function extractRepoId(arg: unknown): string | undefined {
    if (typeof arg === 'string') {
        return arg;
    }
    if (typeof arg === 'object' && arg !== null && 'repoId' in arg) {
        const repoId = (arg as { repoId?: unknown }).repoId;
        return typeof repoId === 'string' ? repoId : undefined;
    }

    return parseLayerTreeItemId(arg).repoId;
}

export function extractProfileId(arg: unknown): string | undefined {
    if (typeof arg === 'string') {
        return arg;
    }
    if (typeof arg === 'object' && arg !== null && 'profileId' in arg) {
        const profileId = (arg as { profileId?: unknown }).profileId;
        return typeof profileId === 'string' ? profileId : undefined;
    }
    return undefined;
}

export function getProfileDisplayName(profileId: string, profile?: ProfileConfig): string {
    const displayName = profile?.displayName?.trim();
    return displayName && displayName.length > 0 ? displayName : profileId;
}

export function buildProfileLayerOverrideKey(repoId: string, layerPath: string): string {
    return `${repoId}:${normalizeLayerPath(layerPath)}`;
}

function cloneProfileLayerOverride(override: ProfileLayerOverride): ProfileLayerOverride {
    return {
        repoId: override.repoId,
        path: normalizeLayerPath(override.path),
        ...(override.enabled !== undefined ? { enabled: override.enabled } : {}),
    };
}

export function getProfileLayerOverride(
    profile: ProfileConfig | undefined,
    repoId: string,
    layerPath: string,
): ProfileLayerOverride | undefined {
    const expectedKey = buildProfileLayerOverrideKey(repoId, layerPath);
    return profile?.layerOverrides?.find(
        (override) => buildProfileLayerOverrideKey(override.repoId, override.path) === expectedKey,
    );
}

export function updateProfileLayerOverride(
    profile: ProfileConfig,
    repoId: string,
    layerPath: string,
    mutation: {
        enabled?: boolean;
    },
): ProfileLayerOverride {
    const normalizedPath = normalizeLayerPath(layerPath);
    const nextOverrides = [...(profile.layerOverrides ?? []).map(cloneProfileLayerOverride)];
    const expectedKey = buildProfileLayerOverrideKey(repoId, normalizedPath);
    const existingIndex = nextOverrides.findIndex(
        (override) => buildProfileLayerOverrideKey(override.repoId, override.path) === expectedKey,
    );
    const current = existingIndex >= 0 ? nextOverrides[existingIndex] : undefined;
    const nextOverride: ProfileLayerOverride = {
        repoId,
        path: normalizedPath,
        ...(current?.enabled !== undefined ? { enabled: current.enabled } : {}),
        ...(mutation.enabled !== undefined ? { enabled: mutation.enabled } : {}),
    };

    if (existingIndex >= 0) {
        nextOverrides[existingIndex] = nextOverride;
    } else {
        nextOverrides.push(nextOverride);
    }

    profile.layerOverrides = nextOverrides;
    return nextOverride;
}

export function projectConfigForProfile(
    config: MetaFlowConfig,
    profileId: string | undefined = config.activeProfile,
): MetaFlowConfig {
    const profile = profileId ? config.profiles?.[profileId] : undefined;
    if (profile?.enabledCapabilities !== undefined) {
        const selected = new Set(profile.enabledCapabilities);
        return {
            ...config,
            ...(config.layerSources !== undefined
                ? {
                      layerSources: config.layerSources.map((layerSource) => ({
                          ...layerSource,
                          enabled: selected.has(
                              `${layerSource.repoId}:${normalizeLayerPath(layerSource.path)}`,
                          ),
                      })),
                  }
                : {}),
        };
    }

    if (!profile?.layerOverrides || profile.layerOverrides.length === 0) {
        return config;
    }

    const overrideByKey = new Map(
        profile.layerOverrides.map((override) => [
            buildProfileLayerOverrideKey(override.repoId, override.path),
            cloneProfileLayerOverride(override),
        ]),
    );

    const metadataRepos = config.metadataRepos?.map((repo) => ({
        ...repo,
        capabilities: repo.capabilities?.map((capability) => {
            const override = overrideByKey.get(
                buildProfileLayerOverrideKey(repo.id, capability.path),
            );
            if (!override) {
                return {
                    ...capability,
                    ...(capability.injection !== undefined
                        ? { injection: { ...capability.injection } }
                        : {}),
                };
            }

            return {
                ...capability,
                ...(override.enabled !== undefined ? { enabled: override.enabled } : {}),
                ...(capability.injection !== undefined
                    ? { injection: { ...capability.injection } }
                    : {}),
            };
        }),
        ...(repo.injection !== undefined ? { injection: { ...repo.injection } } : {}),
        ...(repo.discover !== undefined ? { discover: { ...repo.discover } } : {}),
    }));

    const layerSources = config.layerSources?.map((layerSource) => {
        const override = overrideByKey.get(
            buildProfileLayerOverrideKey(layerSource.repoId, layerSource.path),
        );
        if (!override) {
            return {
                ...layerSource,
                ...(layerSource.injection !== undefined
                    ? { injection: { ...layerSource.injection } }
                    : {}),
            };
        }

        return {
            ...layerSource,
            ...(override.enabled !== undefined ? { enabled: override.enabled } : {}),
            ...(layerSource.injection !== undefined
                ? { injection: { ...layerSource.injection } }
                : {}),
        };
    });

    return {
        ...config,
        ...(metadataRepos !== undefined ? { metadataRepos } : {}),
        ...(layerSources !== undefined ? { layerSources } : {}),
        ...(config.profiles !== undefined ? { profiles: { ...config.profiles } } : {}),
        ...(config.injection !== undefined ? { injection: { ...config.injection } } : {}),
    };
}

export function deriveProfileId(displayName: string, existingProfileIds: Set<string>): string {
    const base =
        displayName
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'profile';

    let candidate = base;
    let suffix = 2;
    while (existingProfileIds.has(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
    return candidate;
}

export function cloneProfileConfig(profile?: ProfileConfig): ProfileConfig {
    if (!profile) {
        return {};
    }

    return {
        ...(profile.displayName !== undefined ? { displayName: profile.displayName } : {}),
        ...(profile.enabledCapabilities !== undefined
            ? { enabledCapabilities: [...profile.enabledCapabilities] }
            : {}),
        ...(profile.enable !== undefined ? { enable: [...profile.enable] } : {}),
        ...(profile.disable !== undefined ? { disable: [...profile.disable] } : {}),
        ...(profile.layerOverrides !== undefined
            ? {
                  layerOverrides: profile.layerOverrides.map(cloneProfileLayerOverride),
              }
            : {}),
    };
}

export function addProfileToConfig(
    config: Pick<MetaFlowConfig, 'profiles'>,
    displayName: string,
    sourceProfileId?: string,
): { profileId: string; profile: ProfileConfig } {
    const normalizedDisplayName = displayName.trim();
    if (!normalizedDisplayName) {
        throw new Error('Profile name is required.');
    }

    const profiles = config.profiles ?? {};
    const existingDisplayNames = new Set(
        Object.entries(profiles).map(([profileId, profile]) =>
            getProfileDisplayName(profileId, profile),
        ),
    );
    if (existingDisplayNames.has(normalizedDisplayName)) {
        throw new Error(`Profile name "${normalizedDisplayName}" already exists.`);
    }

    const sourceProfile = sourceProfileId ? profiles[sourceProfileId] : undefined;
    if (sourceProfileId && !sourceProfile) {
        throw new Error(`Profile "${sourceProfileId}" was not found.`);
    }

    const profileId = deriveProfileId(normalizedDisplayName, new Set(Object.keys(profiles)));
    const profile = cloneProfileConfig(sourceProfile);
    profile.displayName = normalizedDisplayName;
    config.profiles = {
        ...profiles,
        [profileId]: profile,
    };
    return { profileId, profile };
}

export function deleteProfileFromConfig(
    config: Pick<MetaFlowConfig, 'profiles' | 'activeProfile'>,
    profileId: string,
    fallbackProfileId: string = DEFAULT_PROFILE_ID,
): string | undefined {
    if (profileId === DEFAULT_PROFILE_ID) {
        throw new Error('The default profile cannot be deleted.');
    }

    const profiles = config.profiles ?? {};
    if (!profiles[profileId]) {
        throw new Error(`Profile "${profileId}" was not found.`);
    }

    delete profiles[profileId];
    config.profiles = { ...profiles };

    if (config.activeProfile === profileId) {
        const nextActiveProfile = config.profiles[fallbackProfileId]
            ? fallbackProfileId
            : Object.keys(config.profiles)[0];
        config.activeProfile = nextActiveProfile;
        return nextActiveProfile;
    }

    return config.activeProfile;
}

export function extractRefreshCommandOptions(arg: unknown): RefreshCommandOptions {
    if (typeof arg !== 'object' || arg === null) {
        return {};
    }

    const selectionOnly = (arg as { selectionOnly?: unknown }).selectionOnly;
    const skipAutoApply = (arg as { skipAutoApply?: unknown }).skipAutoApply;
    const skipBuiltInAutoApply = (arg as { skipBuiltInAutoApply?: unknown }).skipBuiltInAutoApply;
    const skipConfigMaintenance = (arg as { skipConfigMaintenance?: unknown })
        .skipConfigMaintenance;
    const skipRepoSync = (arg as { skipRepoSync?: unknown }).skipRepoSync;
    const skipSettingsInjection = (arg as { skipSettingsInjection?: unknown })
        .skipSettingsInjection;
    const skipLoadingState = (arg as { skipLoadingState?: unknown }).skipLoadingState;
    const skipStateChangeEvent = (arg as { skipStateChangeEvent?: unknown }).skipStateChangeEvent;
    const preferStateConfig = (arg as { preferStateConfig?: unknown }).preferStateConfig;
    const nonInteractive = (arg as { nonInteractive?: unknown }).nonInteractive;
    const forceDiscovery = (arg as { forceDiscovery?: unknown }).forceDiscovery;
    const forceDiscoveryRepoId = (arg as { forceDiscoveryRepoId?: unknown }).forceDiscoveryRepoId;
    return {
        selectionOnly: selectionOnly === true,
        skipAutoApply: typeof skipAutoApply === 'boolean' ? skipAutoApply : undefined,
        skipBuiltInAutoApply:
            typeof skipBuiltInAutoApply === 'boolean' ? skipBuiltInAutoApply : undefined,
        skipConfigMaintenance:
            typeof skipConfigMaintenance === 'boolean' ? skipConfigMaintenance : undefined,
        skipRepoSync: typeof skipRepoSync === 'boolean' ? skipRepoSync : undefined,
        skipSettingsInjection:
            typeof skipSettingsInjection === 'boolean' ? skipSettingsInjection : undefined,
        skipLoadingState: typeof skipLoadingState === 'boolean' ? skipLoadingState : undefined,
        skipStateChangeEvent:
            typeof skipStateChangeEvent === 'boolean' ? skipStateChangeEvent : undefined,
        preferStateConfig: typeof preferStateConfig === 'boolean' ? preferStateConfig : undefined,
        nonInteractive: typeof nonInteractive === 'boolean' ? nonInteractive : undefined,
        forceDiscovery: typeof forceDiscovery === 'boolean' ? forceDiscovery : undefined,
        forceDiscoveryRepoId:
            typeof forceDiscoveryRepoId === 'string' ? forceDiscoveryRepoId : undefined,
    };
}

export function extractApplyCommandOptions(arg: unknown): ApplyCommandOptions {
    if (typeof arg !== 'object' || arg === null) {
        return {};
    }

    const skipRefresh = (arg as { skipRefresh?: unknown }).skipRefresh;
    const markApply = (arg as { markApply?: unknown }).markApply;
    const options: ApplyCommandOptions = {
        skipRefresh: typeof skipRefresh === 'boolean' ? skipRefresh : undefined,
    };
    if (typeof markApply === 'boolean') {
        options.markApply = markApply;
    }
    return options;
}

/** Restore the discovered capability catalog held in state.json into runtime config. */
export function restoreCapabilityCatalog(
    config: MetaFlowConfig,
    workspaceRoot: string,
    catalogEntries: Array<{ repoId: string; path: string }> | undefined,
): void {
    if (!config.metadataRepos) {
        return;
    }

    const sources = new Map<string, LayerSource>();
    const addSource = (source: LayerSource): void => {
        const normalizedPath = normalizeLayerPath(source.path);
        const key = buildProfileLayerOverrideKey(source.repoId, normalizedPath);
        const existing = sources.get(key);
        sources.set(key, {
            ...(existing ?? {}),
            ...source,
            path: normalizedPath,
            ...(existing?.injection || source.injection
                ? { injection: { ...(existing?.injection ?? {}), ...(source.injection ?? {}) } }
                : {}),
        });
    };

    for (const entry of catalogEntries ?? []) {
        const repo = config.metadataRepos.find((candidate) => candidate.id === entry.repoId);
        if (!repo) {
            continue;
        }

        const repoRoot = resolvePathFromWorkspace(workspaceRoot, repo.localPath);
        if (entry.path === '.' && isMarketplaceRepositoryRoot(repoRoot)) {
            continue;
        }

        addSource({
            repoId: entry.repoId,
            path: entry.path,
            ...(repo.injection !== undefined ? { injection: { ...repo.injection } } : {}),
            ...(repo.fileNamingStrategy !== undefined
                ? { fileNamingStrategy: repo.fileNamingStrategy }
                : {}),
        });
    }

    for (const source of config.layerSources ?? []) {
        addSource(source);
    }

    for (const source of sources.values()) {
        const reference = `${source.repoId}:${source.path}`;
        const override = config.capabilityOverrides?.[reference];
        if (override?.injection !== undefined) {
            source.injection = {
                ...(source.injection ?? {}),
                ...override.injection,
            };
        }
        if (override?.fileNamingStrategy !== undefined) {
            source.fileNamingStrategy = override.fileNamingStrategy;
        }
    }

    config.layerSources = Array.from(sources.values());
}

/**
 * Fold accidentally discovered strict-v1 extension layers into their owning package.
 * Profiles selecting an extension select the complete package instead.
 */
export function repairAgentPluginExtensionLayers(
    config: MetaFlowConfig,
    workspaceRoot: string,
): { repaired: string[]; blocked: string[]; configChanged: boolean } {
    const repaired: string[] = [];
    const blocked: string[] = [];
    let configChanged = false;
    const sources = config.layerSources ?? [];
    const replacements = new Map<string, { repoId: string; path: string }>();

    for (const source of sources) {
        const repo = config.metadataRepos?.find((candidate) => candidate.id === source.repoId);
        if (!repo) {
            continue;
        }
        const sourcePath = normalizeLayerPath(source.path);
        const owner = getAgentPluginExtensionOwner(
            resolvePathFromWorkspace(workspaceRoot, repo.localPath),
            sourcePath,
        );
        if (owner === undefined) {
            continue;
        }
        const reference = `${source.repoId}:${sourcePath}`;
        if (config.capabilityOverrides?.[reference]) {
            blocked.push(reference);
            continue;
        }
        replacements.set(reference, { repoId: source.repoId, path: owner });
        repaired.push(reference);
    }

    for (const profile of Object.values(config.profiles ?? {})) {
        if (!profile.enabledCapabilities) {
            continue;
        }
        const selected = new Set<string>();
        for (const reference of profile.enabledCapabilities) {
            const replacement = replacements.get(reference);
            if (replacement) {
                selected.add(`${replacement.repoId}:${replacement.path}`);
                configChanged = true;
            } else {
                selected.add(reference);
            }
        }
        profile.enabledCapabilities = Array.from(selected);
    }

    config.layerSources = sources.filter(
        (source) => !replacements.has(`${source.repoId}:${normalizeLayerPath(source.path)}`),
    );
    for (const replacement of replacements.values()) {
        if (
            !config.layerSources.some(
                (source) =>
                    source.repoId === replacement.repoId &&
                    normalizeLayerPath(source.path) === replacement.path,
            )
        ) {
            config.layerSources.push({ ...replacement, enabled: false });
        }
    }
    return { repaired, blocked, configChanged };
}

/** Return the runtime source identities suitable for persistence in state.json. */
export function capabilityCatalogFromConfig(
    config: MetaFlowConfig,
): Array<{ repoId: string; path: string }> {
    return (config.layerSources ?? []).map((source) => ({
        repoId: source.repoId,
        path: normalizeLayerPath(source.path),
    }));
}

export function extractRepoScopeOptions(arg: unknown): RepoScopeOptions {
    if (typeof arg === 'string') {
        return {
            repoId: arg,
            allRepos: false,
            silent: false,
        };
    }

    if (typeof arg !== 'object' || arg === null) {
        return {};
    }

    const repoId = (arg as { repoId?: unknown }).repoId;
    const allRepos = (arg as { allRepos?: unknown }).allRepos;
    const silent = (arg as { silent?: unknown }).silent;
    return {
        repoId: typeof repoId === 'string' ? repoId : undefined,
        allRepos: typeof allRepos === 'boolean' ? allRepos : undefined,
        silent: typeof silent === 'boolean' ? silent : undefined,
    };
}

export function normalizeFilesViewMode(value: unknown): FilesViewMode {
    return value === 'repoTree' ? 'repoTree' : DEFAULT_FILES_VIEW_MODE;
}

export function normalizeLayersViewMode(value: unknown): LayersViewMode {
    if (value === 'flat' || value === 'tree') {
        return value;
    }

    return DEFAULT_LAYERS_VIEW_MODE;
}

export function readManagedViewsState(workspaceRoot?: string): ManagedViewsState {
    if (!workspaceRoot) {
        return {
            filesViewMode: DEFAULT_FILES_VIEW_MODE,
            layersViewMode: DEFAULT_LAYERS_VIEW_MODE,
        };
    }

    const managedState = loadManagedState(workspaceRoot);
    return {
        filesViewMode: normalizeFilesViewMode(managedState.views?.filesViewMode),
        layersViewMode: normalizeLayersViewMode(managedState.views?.layersViewMode),
    };
}

export function writeManagedViewsState(
    workspaceRoot: string,
    patch: Partial<Record<keyof ManagedViewsState, unknown>>,
): ManagedViewsState {
    const managedState = loadManagedState(workspaceRoot);
    const nextViews: ManagedViewsState = {
        filesViewMode: normalizeFilesViewMode(
            patch.filesViewMode ?? managedState.views?.filesViewMode,
        ),
        layersViewMode: normalizeLayersViewMode(
            patch.layersViewMode ?? managedState.views?.layersViewMode,
        ),
    };

    if (
        managedState.views?.filesViewMode !== nextViews.filesViewMode ||
        managedState.views?.layersViewMode !== nextViews.layersViewMode
    ) {
        managedState.views = nextViews;
        saveManagedState(workspaceRoot, managedState);
    }
    return nextViews;
}

export function normalizeAiMetadataAutoApplyMode(value: unknown): AiMetadataAutoApplyMode {
    return value === true;
}

export function isAgentPluginDisposition(value: unknown): value is AgentPluginDisposition {
    return AGENT_PLUGIN_DISPOSITIONS.includes(value as AgentPluginDisposition);
}

/** Return a current-contract config with an explicit repository conformance policy. */
export function withAgentPluginDisposition(
    config: MetaFlowConfig,
    disposition: AgentPluginDisposition,
): MetaFlowConfig {
    return {
        ...config,
        compatibilityVersion: CURRENT_CONFIG_COMPATIBILITY_VERSION,
        agentPlugins: {
            targetVersion: '1.0.0',
            disposition,
        },
    };
}

/**
 * Remove layerSources / layers entries whose directories no longer exist on disk.
 * Mutates config in-place. Returns the display strings of pruned entries.
 */
export function pruneStaleLayerSources(config: MetaFlowConfig, workspaceRoot: string): string[] {
    const pruned: string[] = [];

    const repoRoots = new Map<string, string>();
    if (config.metadataRepos) {
        for (const repo of config.metadataRepos) {
            if (repo.enabled !== false) {
                repoRoots.set(repo.id, resolvePathFromWorkspace(workspaceRoot, repo.localPath));
            }
        }
    }
    if (config.metadataRepo) {
        repoRoots.set(
            'primary',
            resolvePathFromWorkspace(workspaceRoot, config.metadataRepo.localPath),
        );
    }

    if (config.layerSources && config.metadataRepos) {
        const kept = config.layerSources.filter((ls) => {
            const repoRoot = repoRoots.get(ls.repoId);
            if (!repoRoot) {
                return true;
            } // unknown repoId — leave for validator
            const absPath = path.join(repoRoot, ls.path);
            if (!fs.existsSync(absPath)) {
                pruned.push(`${ls.repoId}/${ls.path}`);
                return false;
            }
            return true;
        });
        config.layerSources = kept;
    }

    if (config.metadataRepos) {
        for (const repo of config.metadataRepos) {
            const repoRoot = repoRoots.get(repo.id);
            if (!repoRoot || !repo.capabilities) {
                continue;
            }

            repo.capabilities = repo.capabilities.filter((capability) => {
                const absPath = path.join(repoRoot, capability.path);
                if (fs.existsSync(absPath)) {
                    return true;
                }

                pruned.push(`${repo.id}/${capability.path}`);
                return false;
            });
        }
    }

    if (config.layers && config.metadataRepo) {
        const repoRoot = resolvePathFromWorkspace(workspaceRoot, config.metadataRepo.localPath);
        const kept = config.layers.filter((layerPath) => {
            const absPath = path.join(repoRoot, layerPath);
            if (!fs.existsSync(absPath)) {
                pruned.push(layerPath);
                return false;
            }
            return true;
        });
        config.layers = kept;
    }

    if (config.profiles) {
        for (const [profileId, profile] of Object.entries(config.profiles)) {
            if (!profile.layerOverrides || profile.layerOverrides.length === 0) {
                continue;
            }

            profile.layerOverrides = profile.layerOverrides.filter((override) => {
                const repoRoot = repoRoots.get(override.repoId);
                if (!repoRoot) {
                    return true;
                }

                const absPath = path.join(repoRoot, override.path);
                if (fs.existsSync(absPath)) {
                    return true;
                }

                pruned.push(`profile:${profileId}:${override.repoId}/${override.path}`);
                return false;
            });
        }
    }

    return pruned;
}

export function normalizeLayerPath(layerPath: string): string {
    const normalized = layerPath.replace(/\\/g, '/').replace(/\/\.github$/, '');
    return normalized === '' || normalized === '.github' ? '.' : normalized;
}

export function normalizeAndDeduplicateLayerPaths(config: MetaFlowConfig): boolean {
    let changed = false;

    if (config.layerSources) {
        const merged = new Map<string, { repoId: string; path: string; enabled?: boolean }>();
        for (const source of config.layerSources) {
            const normalizedPath = normalizeLayerPath(source.path);
            if (normalizedPath !== source.path) {
                changed = true;
            }

            const key = `${source.repoId}:${normalizedPath}`;
            const existing = merged.get(key);
            if (!existing) {
                merged.set(key, { ...source, path: normalizedPath });
                continue;
            }

            const existingEnabled = existing.enabled !== false;
            const currentEnabled = source.enabled !== false;
            if (existingEnabled !== currentEnabled) {
                existing.enabled = existingEnabled || currentEnabled;
                changed = true;
            }
        }

        if (merged.size !== config.layerSources.length) {
            changed = true;
        }
        config.layerSources = Array.from(merged.values());
    }

    if (config.layers) {
        const normalizedLayers: string[] = [];
        const seen = new Set<string>();
        for (const layer of config.layers) {
            const normalized = normalizeLayerPath(layer);
            if (normalized !== layer) {
                changed = true;
            }
            if (!seen.has(normalized)) {
                seen.add(normalized);
                normalizedLayers.push(normalized);
            } else {
                changed = true;
            }
        }
        config.layers = normalizedLayers;
    }

    return changed;
}
