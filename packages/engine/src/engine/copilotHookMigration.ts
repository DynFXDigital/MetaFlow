import * as fs from 'fs';
import * as path from 'path';
import * as jsonc from 'jsonc-parser';
import type { MetaFlowConfig } from '../config/configSchema';
import { computeSettingsEntries, isCopilotRepositoryHookPath } from './settingsInjector';
import type { CapabilityWarning, EffectiveFile } from './types';

export { isCopilotRepositoryHookPath } from './settingsInjector';

const COPILOT_EVENTS = new Set([
    'agentStop',
    'errorOccurred',
    'notification',
    'permissionRequest',
    'postToolUse',
    'postToolUseFailure',
    'preCompact',
    'preToolUse',
    'sessionEnd',
    'sessionStart',
    'subagentStart',
    'subagentStop',
    'userPromptSubmitted',
    'userPromptTransformed',
]);
const SHELL_FIELDS = ['command', 'bash', 'powershell'] as const;
const REPOSITORY_FIELDS = new Set(['$schema', 'version', 'hooks', 'disableAllHooks']);
const COMMAND_FIELDS = new Set([
    ...SHELL_FIELDS,
    'type',
    'exec',
    'args',
    'cwd',
    'env',
    'matcher',
    'timeout',
    'timeoutSec',
]);
const COMPATIBLE_EVENTS: Readonly<Record<string, string>> = {
    SessionStart: 'sessionStart',
    SessionEnd: 'sessionEnd',
    UserPromptSubmit: 'userPromptSubmitted',
    PreToolUse: 'preToolUse',
    PostToolUse: 'postToolUse',
    PostToolUseFailure: 'postToolUseFailure',
    PreCompact: 'preCompact',
    Stop: 'agentStop',
    SubagentStart: 'subagentStart',
    SubagentStop: 'subagentStop',
};

export interface CopilotHookMigrationOptions {
    /** Workspace-relative destinations of synchronization entries, keyed by source path. */
    nativeDestinations?: ReadonlyMap<string, string>;
    repositoryHooksEnabled?: boolean;
    managedHooksOnly?: boolean;
    strictPluginOnlyHooks?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonemptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function readHookObject(filePath: string): Record<string, unknown> | undefined {
    try {
        const errors: jsonc.ParseError[] = [];
        const parsed: unknown = jsonc.parse(
            fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''),
            errors,
        );
        return errors.length === 0 && isRecord(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

function orderedJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(orderedJson).join(',')}]`;
    }
    if (isRecord(value)) {
        return `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${orderedJson(value[key])}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

function hookCommandIdentities(config: Record<string, unknown> | undefined): string[] {
    if (!config || config.disableAllHooks === true || !isRecord(config.hooks)) {
        return [];
    }
    return Object.entries(config.hooks).flatMap(([event, entries]) =>
        Array.isArray(entries)
            ? entries
                  .filter(isRecord)
                  .map(
                      (entry) =>
                          `${Object.prototype.hasOwnProperty.call(COMPATIBLE_EVENTS, event) ? COMPATIBLE_EVENTS[event] : event}:${orderedJson({ type: 'command', ...entry })}`,
                  )
            : [],
    );
}

interface NativeHookDestination {
    sourcePath: string;
    destinationPath: string;
}

/** Detect identical commands on the same event in visible repository sources. */
export function assertUniqueCopilotRepositoryHooks(
    workspaceRoot: string,
    destinations: NativeHookDestination[],
): void {
    if (destinations.length === 0) {
        return;
    }
    const hooksDirectory = path.join(workspaceRoot, '.github', 'hooks');
    const destinationPaths = new Set(
        destinations.map(({ destinationPath }) => path.resolve(destinationPath)),
    );
    const existingHookFiles = fs.existsSync(hooksDirectory)
        ? fs
              .readdirSync(hooksDirectory, { withFileTypes: true })
              .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
              .map((entry) => path.join(hooksDirectory, entry.name))
              .filter((filePath) => !destinationPaths.has(path.resolve(filePath)))
        : [];
    const existingSources = [
        ...existingHookFiles,
        ...[
            '.github/copilot/settings.json',
            '.github/copilot/settings.local.json',
            '.claude/settings.json',
            '.claude/settings.local.json',
        ].map((relativePath) => path.join(workspaceRoot, relativePath)),
    ];
    const seen = new Map<string, string>();
    for (const source of existingSources) {
        for (const identity of hookCommandIdentities(readHookObject(source))) {
            seen.set(identity, source);
        }
    }
    for (const { sourcePath, destinationPath } of destinations) {
        for (const identity of hookCommandIdentities(readHookObject(sourcePath))) {
            const otherSource = seen.get(identity);
            if (otherSource) {
                throw new Error(
                    `Copilot hook synchronization found duplicate repository commands in ${otherSource} and ${destinationPath}. Keep one active definition for the event.`,
                );
            }
            seen.set(identity, destinationPath);
        }
    }
}

function warning(code: string, message: string, filePath: string): CapabilityWarning {
    return { code, message, filePath, severity: 'warning' };
}

/** Validate the versioned, camelCase command-hook subset for native migration.
 * Other hook forms can be authored and reviewed directly in the destination.
 * Static shape checks do not establish that a command or its dependencies work.
 */
export function validateCopilotHookConfig(filePath: string): CapabilityWarning[] {
    const invalid = (message: string): CapabilityWarning[] => [
        warning('COPILOT_HOOK_CONFIG_REVIEW_REQUIRED', message, filePath),
    ];
    let config: unknown;
    try {
        config = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
        return invalid('Prepare a readable Copilot hook JSON file before native delivery.');
    }
    if (!isRecord(config) || config.version !== 1 || !isRecord(config.hooks)) {
        return invalid(
            'Native delivery requires a Copilot hook file with version 1 and a hooks map. Review the configuration and its scripts together.',
        );
    }
    if (Object.keys(config).some((field) => !REPOSITORY_FIELDS.has(field))) {
        return invalid(
            'Review unsupported configuration fields and preserve disablement with the documented disableAllHooks option.',
        );
    }
    if (config.disableAllHooks !== undefined && typeof config.disableAllHooks !== 'boolean') {
        return invalid(
            'Use a boolean disableAllHooks value to preserve standalone hook disablement.',
        );
    }
    for (const [event, entries] of Object.entries(config.hooks)) {
        if (!COPILOT_EVENTS.has(event) || !Array.isArray(entries)) {
            return invalid(
                'Review the hook event names and use arrays under documented camelCase Copilot events. Local and compatible aliases can change the input contract.',
            );
        }
        for (const entry of entries) {
            if (!isRecord(entry) || (entry.type !== undefined && entry.type !== 'command')) {
                return invalid(
                    'Review non-command hooks and nested Local hook groups manually before enabling a native copy.',
                );
            }
            if (Object.keys(entry).some((field) => !COMMAND_FIELDS.has(field))) {
                return invalid(
                    'Review unsupported command fields, including Local shell aliases or entry-level enablement.',
                );
            }
            const commandFields = SHELL_FIELDS.filter((field) => entry[field] !== undefined);
            if (
                commandFields.some((field) => !isNonemptyString(entry[field])) ||
                (entry.exec !== undefined
                    ? !isNonemptyString(entry.exec) || commandFields.length > 0
                    : commandFields.length === 0) ||
                (entry.args !== undefined &&
                    (!entry.exec ||
                        !Array.isArray(entry.args) ||
                        entry.args.some((arg) => typeof arg !== 'string')))
            ) {
                return invalid('Supply a valid shell command or exec, with args only for exec.');
            }
            if (
                (entry.cwd !== undefined && !isNonemptyString(entry.cwd)) ||
                (entry.env !== undefined &&
                    (!isRecord(entry.env) ||
                        Object.values(entry.env).some((value) => typeof value !== 'string'))) ||
                (entry.matcher !== undefined && typeof entry.matcher !== 'string') ||
                (entry.timeout !== undefined && entry.timeoutSec !== undefined) ||
                [entry.timeout, entry.timeoutSec].some(
                    (timeout) =>
                        timeout !== undefined &&
                        (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0),
                )
            ) {
                return invalid(
                    'Review the hook working directory, environment, matcher, and timeout fields.',
                );
            }
            if (
                [
                    ...commandFields.map((field) => entry[field]),
                    entry.exec,
                    entry.cwd,
                    ...(Array.isArray(entry.args) ? entry.args : []),
                    ...(isRecord(entry.env) ? Object.values(entry.env) : []),
                ].some(
                    (value) =>
                        typeof value === 'string' &&
                        /\b(?:CLAUDE_|COPILOT_)?PLUGIN_ROOT\b/i.test(value),
                )
            ) {
                return invalid(
                    'This command references a plugin root. Keep the hook and its dependencies in a plugin or author repository-relative paths before native delivery.',
                );
            }
        }
    }
    return [];
}

/** Audit existing delivery without executing or rewriting hooks or enabling a destination. */
export function collectCopilotHookMigrationWarnings(
    effectiveFiles: EffectiveFile[],
    workspaceRoot: string,
    config: MetaFlowConfig,
    options: CopilotHookMigrationOptions = {},
): CapabilityWarning[] {
    const warnings: CapabilityWarning[] = [];
    const legacyPaths = new Set<string>();
    for (const field of ['preApply', 'postApply'] as const) {
        const legacyPath = config.hooks?.[field];
        if (!legacyPath) {
            continue;
        }
        const filePath = path.resolve(workspaceRoot, legacyPath);
        legacyPaths.add(filePath);
        warnings.push(
            warning(
                'COPILOT_HOOK_LEGACY_APPLY_PATH',
                `hooks.${field} is a legacy Local hook location. MetaFlow does not execute this path during Apply. Review the hook's intended event and script before migrating it.`,
                filePath,
            ),
        );
    }

    const locations = computeSettingsEntries(effectiveFiles, workspaceRoot, config).find(
        (entry) => entry.key === 'chat.hookFilesLocations',
    );
    for (const location of Object.keys(locations?.value ?? {})) {
        const filePath = path.resolve(workspaceRoot, location);
        if (!legacyPaths.has(filePath) && !isCopilotRepositoryHookPath(location)) {
            warnings.push(
                warning(
                    'COPILOT_HOOK_LOCAL_LOCATION',
                    'Copilot ignores chat.hookFilesLocations. Review the hook event, commands, scripts, and enablement before choosing a native repository or plugin source. Check for duplicate sources before enabling it.',
                    filePath,
                ),
            );
        }
    }

    for (const file of effectiveFiles) {
        if (file.classification !== 'synchronized') {
            continue;
        }
        const relativePath = file.relativePath.replace(/\\/g, '/').replace(/^\.github\//, '');
        if (relativePath !== 'hooks.json' && !/^hooks\/.*\.json$/.test(relativePath)) {
            continue;
        }
        const destination =
            options.nativeDestinations?.get(file.sourcePath) ?? `.github/${relativePath}`;
        if (!isCopilotRepositoryHookPath(destination)) {
            if (relativePath.split('/').length > 2) {
                try {
                    const config: unknown = JSON.parse(
                        fs.readFileSync(file.sourcePath, 'utf8').replace(/^\uFEFF/, ''),
                    );
                    if (
                        !isRecord(config) ||
                        !Object.prototype.hasOwnProperty.call(config, 'hooks')
                    ) {
                        continue;
                    }
                } catch {
                    continue;
                }
            }
            warnings.push(
                warning(
                    'COPILOT_HOOK_NATIVE_PATH_UNDISCOVERABLE',
                    'Repository hook configuration must be a JSON file immediately under .github/hooks. Nested directories can hold dependencies.',
                    file.sourcePath,
                ),
            );
            continue;
        }
        warnings.push(...validateCopilotHookConfig(file.sourcePath));
        if (config.synchronization?.copilotNativeHooks !== true) {
            warnings.push(
                warning(
                    'COPILOT_HOOK_NATIVE_OPT_IN_REQUIRED',
                    'Native repository delivery requires explicit synchronization.copilotNativeHooks consent. Review dependencies, disabled locations, and duplicate native sources before enabling it.',
                    file.sourcePath,
                ),
            );
        }
        if (
            options.repositoryHooksEnabled === false ||
            options.managedHooksOnly ||
            options.strictPluginOnlyHooks
        ) {
            warnings.push(
                warning(
                    'COPILOT_HOOK_REPOSITORY_POLICY',
                    'The reported Copilot hook policy or user setting excludes repository hooks. Review policy in the target session before relying on this hook.',
                    file.sourcePath,
                ),
            );
        }
    }
    return warnings;
}
