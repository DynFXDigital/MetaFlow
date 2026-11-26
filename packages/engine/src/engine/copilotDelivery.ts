import * as fs from 'fs';
import * as path from 'path';
import type { MetaFlowConfig } from '../config/configSchema';
import { isValidAgentPluginName } from './agentPluginCompatibility';
import { getArtifactType } from './artifactType';
import { resolvePluginRootPath } from './settingsInjector';
import type { EffectiveFile } from './types';

type Route = 'plugin' | 'repository' | 'editor' | 'local-only' | 'unsupported';
type PluginState = 'unknown' | 'enabled' | 'disabled' | 'not-listed' | 'ambiguous';

export interface CopilotPluginInventoryEntry {
    name: string;
    marketplace?: string;
    enabled: boolean;
}

export function parseCopilotPluginInventory(contents: string): CopilotPluginInventoryEntry[] {
    const value: unknown = JSON.parse(contents.replace(/^\uFEFF/, ''));
    if (!Array.isArray(value)) {
        throw new Error(
            'Copilot plugin inventory must be the JSON array from copilot plugin list --json.',
        );
    }
    return value.map((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            throw new Error('Invalid row in Copilot plugin inventory.');
        }
        const { name, marketplace, enabled } = entry as Record<string, unknown>;
        if (
            typeof name !== 'string' ||
            !name ||
            (marketplace !== undefined && typeof marketplace !== 'string') ||
            typeof enabled !== 'boolean'
        ) {
            throw new Error('Copilot plugin inventory rows require a name and an enabled boolean.');
        }
        return { name, marketplace, enabled };
    });
}

function readObject(file: string): Record<string, unknown> | undefined {
    try {
        const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            return value as Record<string, unknown>;
        }
    } catch {
        return undefined;
    }
    return undefined;
}

function readPluginName(root: string): string | undefined {
    for (const manifest of [
        '.plugin/plugin.json',
        'plugin.json',
        '.github/plugin/plugin.json',
        'plugin/plugin.json',
        '.claude-plugin/plugin.json',
    ]) {
        const file = path.join(root, manifest);
        if (fs.existsSync(file)) {
            const name = readObject(file)?.name;
            return typeof name === 'string' && isValidAgentPluginName(name) ? name : undefined;
        }
    }
    return undefined;
}

function findMarketplaceId(root: string, name: string): string | undefined {
    let directory = root;
    for (;;) {
        const marketplace = readObject(path.join(directory, '.github/plugin/marketplace.json'));
        if (
            typeof marketplace?.name === 'string' &&
            /^[a-z0-9][a-z0-9._-]*$/i.test(marketplace.name) &&
            Array.isArray(marketplace.plugins) &&
            marketplace.plugins.filter((entry) => entry?.name === name).length === 1 &&
            marketplace.plugins.some(
                (entry) =>
                    entry?.name === name &&
                    typeof entry.source === 'string' &&
                    !path.isAbsolute(entry.source) &&
                    path.resolve(directory, entry.source) === path.resolve(root),
            )
        ) {
            return `${name}@${marketplace.name}`;
        }
        const parent = path.dirname(directory);
        if (parent === directory || fs.existsSync(path.join(directory, '.git'))) {
            return undefined;
        }
        directory = parent;
    }
}

function pluginState(
    marketplaceId: string | undefined,
    inventory: readonly CopilotPluginInventoryEntry[] | undefined,
): PluginState {
    if (marketplaceId === undefined || inventory === undefined) {
        return 'unknown';
    }
    const matches = inventory.filter(
        (entry) => `${entry.name}@${entry.marketplace}` === marketplaceId,
    );
    if (matches.length === 0) {
        return 'not-listed';
    }
    if (matches.length > 1) {
        return 'ambiguous';
    }
    return matches[0].enabled ? 'enabled' : 'disabled';
}

export function describeCopilotDelivery(
    files: readonly EffectiveFile[],
    options: {
        cliInventory?: readonly CopilotPluginInventoryEntry[];
        editorPluginsEnabled?: boolean;
        editorRepositoryHooksEnabled?: boolean;
        config?: Pick<MetaFlowConfig, 'fileNamingStrategy' | 'layerSources' | 'synchronization'>;
    } = {},
) {
    const routes = new Map<string, { artifact: string; route: Route; files: number }>();
    const roots = new Map<string, Set<string>>();
    const naming = new Map(
        options.config?.layerSources
            ?.filter((source) => source.fileNamingStrategy !== undefined)
            .map((source) => [
                `${source.repoId}/${source.path.replace(/\\/g, '/')}`,
                source.fileNamingStrategy,
            ]),
    );
    const notes = new Set<string>();
    for (const file of files) {
        const artifact = getArtifactType(file.relativePath);
        const relative = file.relativePath.replace(/\\/g, '/').replace(/^\.github\//, '');
        const isPromptFile = /\.prompt\.md$/i.test(relative);
        if (file.classification === 'plugin' && !isPromptFile) {
            const root = resolvePluginRootPath(file);
            if (root !== undefined) {
                if (!roots.has(root)) {
                    roots.set(root, new Set());
                }
                roots.get(root)!.add(file.sourceLayer);
            }
        }
        if (artifact === 'other' && !isPromptFile && relative !== 'hooks.json') {
            continue;
        }
        const kind = relative === 'hooks.json' ? 'hooks' : artifact;
        let route: Route;
        if (isPromptFile || (kind === 'hooks' && file.classification === 'settings')) {
            route = 'local-only';
        } else if (file.classification === 'plugin') {
            route = 'plugin';
        } else if (file.classification === 'settings') {
            route = 'editor';
        } else if (
            (kind === 'skills' && relative.startsWith('skills/')) ||
            (kind === 'instructions' &&
                (relative === 'copilot-instructions.md' ||
                    (relative.startsWith('instructions/') &&
                        relative.endsWith('.instructions.md')))) ||
            (kind === 'agents' &&
                relative.startsWith('agents/') &&
                relative.endsWith('.agent.md')) ||
            (kind === 'hooks' && /^hooks\/[^/]+\.json$/i.test(relative))
        ) {
            route = 'repository';
        } else {
            route = 'unsupported';
        }
        if (route === 'repository' && /^skills\/[^/]+\/SKILL\.md$/.test(relative)) {
            if (
                (naming.get(file.sourceLayer) ?? options.config?.fileNamingStrategy) !==
                'original-unless-conflict'
            ) {
                route = 'unsupported';
                notes.add(
                    'Synchronized skill entry points need original-unless-conflict naming to retain SKILL.md.',
                );
            }
        }
        if (
            relative === 'copilot-instructions.md' &&
            !options.config?.synchronization?.repoWideCopilotInstructions
        ) {
            route = 'unsupported';
            notes.add(
                'Repository-wide instructions require explicit MetaFlow synchronization consent.',
            );
        }
        if (
            route === 'repository' &&
            kind === 'hooks' &&
            options.config?.synchronization?.copilotNativeHooks !== true
        ) {
            route = 'unsupported';
            notes.add('Repository hook delivery requires explicit native synchronization consent.');
        }
        if (
            route === 'repository' &&
            kind === 'hooks' &&
            options.editorRepositoryHooksEnabled === false
        ) {
            notes.add(
                'VS Code User settings have chat.useHooks=false. Check the effective policy before relying on repository hooks.',
            );
        }
        if (route === 'editor') {
            notes.add(
                'Editor location settings do not configure Copilot CLI or the GitHub Copilot app.',
            );
        }
        if (route === 'local-only') {
            notes.add(
                'Migrate Local prompt files to skills and Local hook locations to a supported Copilot hook source.',
            );
        }
        const key = `${kind}/${route}`;
        const row = routes.get(key) ?? { artifact: kind, route, files: 0 };
        row.files++;
        routes.set(key, row);
    }

    return {
        notes: [...notes].sort(),
        routes: [...routes.values()].sort(
            (left, right) =>
                left.artifact.localeCompare(right.artifact) ||
                left.route.localeCompare(right.route),
        ),
        plugins: [...roots.entries()].map(([root, layers]) => {
            const name = readPluginName(root);
            const marketplaceId = name ? findMarketplaceId(root, name) : undefined;
            return {
                root,
                layers: [...layers].sort(),
                name,
                marketplaceId,
                vsCode: options.editorPluginsEnabled === false ? 'disabled-in-editor' : 'unknown',
                cli: pluginState(marketplaceId, options.cliInventory),
                app: 'unknown',
            };
        }),
    };
}

export function formatCopilotDelivery(
    report: ReturnType<typeof describeCopilotDelivery>,
): string[] {
    return [
        'Copilot harness routes (configured intent; verify in a fresh session):',
        ...report.routes.map(
            ({ artifact, route, files }) => `  ${artifact}: ${route} (${files} file(s))`,
        ),
        ...report.notes.map((note) => `  ${note}`),
        ...(report.plugins.some(({ vsCode }) => vsCode === 'disabled-in-editor')
            ? [
                  '  VS Code reports chat.plugins.enabled=false. Check Developer: Policy Diagnostics for the effective policy source.',
              ]
            : []),
        ...report.plugins.map(
            ({ layers, name, marketplaceId, vsCode, cli, app }) =>
                `  Plugin ${marketplaceId ?? name ?? '(missing or invalid manifest)'} [${layers.join(', ')}]: VS Code ${vsCode}, CLI ${cli}, app ${app}`,
        ),
    ];
}
