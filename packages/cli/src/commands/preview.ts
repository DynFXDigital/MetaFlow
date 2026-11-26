import { Command } from 'commander';
import {
    computeSettingsEntries,
    preview,
    withReadOnlyRootSynchronizationAuthorization,
} from '@metaflow/engine';
import type { RootSynchronizationAuthorization } from '@metaflow/engine';
import {
    formatSurfacedConflictWarnings,
    formatPiTargetDiagnostics,
    getWorkspaceRoot,
    loadConfigOrExit,
    resolvePiTargetPlan,
    resolveSurfacedFileConflicts,
    resolveWorkspaceArtifacts,
} from './common';

function formatFileProvenance(sourceLayer: string, sourceRepo?: string): string {
    return sourceRepo ? `${sourceLayer} (${sourceRepo})` : sourceLayer;
}

function summarizeSources(files: Array<{ sourceLayer: string; sourceRepo?: string }>): string[] {
    const counts = new Map<string, number>();

    for (const file of files) {
        const label = formatFileProvenance(file.sourceLayer, file.sourceRepo);
        counts.set(label, (counts.get(label) ?? 0) + 1);
    }

    return Array.from(counts.entries())
        .sort((left, right) => left[0].localeCompare(right[0], undefined, { sensitivity: 'base' }))
        .map(([label, count]) => `${label}: ${count}`);
}

function summarizeSettingsEntries(
    entries: Array<{ key: string; value: string | string[] | Record<string, boolean> }>,
): string[] {
    return entries
        .map((entry) => {
            const locations = Array.isArray(entry.value)
                ? entry.value
                : typeof entry.value === 'string'
                  ? [entry.value]
                  : Object.keys(entry.value);
            const joinedLocations = locations
                .sort((left, right) => left.localeCompare(right))
                .join(', ');
            return `${entry.key}: ${joinedLocations}`;
        })
        .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
}

export function registerPreviewCommand(program: Command): void {
    program
        .command('preview')
        .description('Preview effective files and pending changes')
        .option('--json', 'Output as JSON')
        .action((options: { json?: boolean }) => {
            const workspaceRoot = getWorkspaceRoot(program);
            const loaded = loadConfigOrExit(workspaceRoot);
            if (!loaded) {
                return;
            }
            try {
                const calculatePreview = (
                    config: typeof loaded.config,
                    authorization?: RootSynchronizationAuthorization,
                ) => {
                    const resolved = resolveWorkspaceArtifacts(config, workspaceRoot);
                    const files = resolved.effectiveFiles;
                    const piPlan = resolvePiTargetPlan(config, workspaceRoot, resolved.layers);
                    const changes = preview(
                        workspaceRoot,
                        files,
                        undefined,
                        config.fileNamingStrategy,
                        config.layerSources,
                        config.synchronization?.repoWideCopilotInstructions === true,
                        authorization,
                        loaded.configPath,
                        config.synchronization?.copilotNativeHooks === true,
                    );
                    const conflicts = resolveSurfacedFileConflicts(config, workspaceRoot);
                    const warnings = formatSurfacedConflictWarnings(conflicts);
                    const settingsEntries = computeSettingsEntries(files, workspaceRoot, config);
                    const settingsEntrySummary = summarizeSettingsEntries(settingsEntries);
                    const sourceSummary = summarizeSources(files);
                    const settingsCount = files.filter(
                        (file) => file.classification === 'settings',
                    ).length;
                    const synchronizedCount = files.length - settingsCount;
                    return {
                        files,
                        changes,
                        conflicts,
                        warnings,
                        settingsEntries,
                        settingsEntrySummary,
                        sourceSummary,
                        settingsCount,
                        synchronizedCount,
                        piPlan,
                    };
                };

                const rootPolicyEnabled =
                    loaded.config.synchronization?.repoWideCopilotInstructions === true;
                if (loaded.migrationRequired && rootPolicyEnabled) {
                    throw new Error(
                        'Configuration migration is required before repository-wide Copilot instruction synchronization can be previewed; run metaflow apply first.',
                    );
                }

                const calculated = rootPolicyEnabled
                    ? withReadOnlyRootSynchronizationAuthorization(
                          loaded.configPath,
                          (authorization, attested) =>
                              calculatePreview(attested.config, authorization),
                      )
                    : calculatePreview(loaded.config);
                const {
                    files,
                    changes,
                    conflicts,
                    warnings,
                    settingsEntries,
                    settingsEntrySummary,
                    sourceSummary,
                    settingsCount,
                    synchronizedCount,
                    piPlan,
                } = calculated;
                const piDiagnostics = formatPiTargetDiagnostics(piPlan);

                if (options.json) {
                    const data = {
                        summary: {
                            total: files.length,
                            settings: settingsCount,
                            synchronized: synchronizedCount,
                            sourceCount: sourceSummary.length,
                        },
                        effectiveFiles: files.map((f) => ({
                            relativePath: f.relativePath,
                            classification: f.classification,
                            sourceLayer: f.sourceLayer,
                            sourceRepo: f.sourceRepo ?? null,
                        })),
                        pendingChanges: changes.map((c) => ({
                            relativePath: c.relativePath,
                            action: c.action,
                            reason: c.reason ?? null,
                        })),
                        retained:
                            (changes as typeof changes & { retained?: unknown }).retained ?? [],
                        settingsEntries,
                        sources: sourceSummary,
                        surfacedFileConflicts: conflicts,
                        warnings,
                        piTarget: {
                            enabled: piPlan.enabled,
                            blocked: piPlan.blocked,
                            stateAction: piPlan.stateAction,
                            pendingChanges: piPlan.changes,
                            diagnostics: piPlan.diagnostics,
                        },
                    };
                    console.log(JSON.stringify(data, null, 2));
                    if (piPlan.blocked) {
                        process.exitCode = 1;
                    }
                    return;
                }

                if (
                    files.length === 0 &&
                    piPlan.changes.length === 0 &&
                    piDiagnostics.length === 0
                ) {
                    console.log('No files in overlay.');
                    return;
                }

                if (files.length > 0) {
                    console.log('Effective files:');
                    for (const f of files) {
                        console.log(
                            `  [${f.classification}] ${f.relativePath} @ ${formatFileProvenance(f.sourceLayer, f.sourceRepo)}`,
                        );
                    }
                }
                console.log(
                    `\nSummary: ${files.length} total (${settingsCount} settings, ${synchronizedCount} synchronized)`,
                );
                if (settingsEntrySummary.length > 0) {
                    console.log(`Settings Entries: ${settingsEntrySummary.length}`);
                    for (const summary of settingsEntrySummary) {
                        console.log(`  - ${summary}`);
                    }
                }
                if (sourceSummary.length > 0) {
                    console.log(`Sources: ${sourceSummary.length}`);
                    for (const source of sourceSummary) {
                        console.log(`  - ${source}`);
                    }
                }

                if (changes.length > 0) {
                    console.log(`\nPending changes (${changes.length}):`);
                    for (const c of changes) {
                        const suffix = c.reason ? ` (${c.reason})` : '';
                        console.log(`  ${c.action} ${c.relativePath}${suffix}`);
                    }
                }
                const retained =
                    (
                        changes as typeof changes & {
                            retained?: Array<{ relativePath: string; status: string }>;
                        }
                    ).retained ?? [];
                if (retained.length > 0) {
                    console.log(
                        `\nRetained while root synchronization is disabled (${retained.length}):`,
                    );
                    for (const file of retained) {
                        console.log(`  ${file.relativePath} (${file.status})`);
                    }
                }

                if (warnings.length > 0) {
                    console.log(`\nWarnings (${warnings.length}):`);
                    for (const warning of warnings) {
                        console.log(`  ! ${warning}`);
                    }
                }
                if (piPlan.changes.length > 0) {
                    console.log(`\nPi target changes (${piPlan.changes.length}):`);
                    for (const change of piPlan.changes) {
                        console.log(`  ${change.action} ${change.relativePath}`);
                    }
                }
                if (piDiagnostics.length > 0) {
                    console.log(`\nPi target diagnostics (${piDiagnostics.length}):`);
                    for (const diagnostic of piDiagnostics) {
                        console.log(`  ! ${diagnostic}`);
                    }
                }
                if (piPlan.blocked) {
                    process.exitCode = 1;
                }
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                if (options.json) {
                    console.log(JSON.stringify({ error: message }, null, 2));
                } else {
                    console.error(`Error: ${message}`);
                }
                process.exitCode = 1;
            }
        });
}
