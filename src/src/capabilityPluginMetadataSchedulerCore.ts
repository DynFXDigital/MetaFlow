import * as fs from 'node:fs';
import * as path from 'node:path';
import { hasValidReadmeDescriptorAtRoot, isMarketplaceRepositoryRoot } from '@metaflow/engine';

export const CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS = [
    '**/README.md',
    '**/CAPABILITY.md',
    '**/plugin.json',
    '**/instructions/**',
    '**/commands/**',
    '**/skills/**',
    '**/agents/**',
] as const;

const KNOWN_CAPABILITY_ARTIFACT_ROOTS = [
    'instructions',
    'prompts',
    'skills',
    'agents',
    'hooks',
    'chatmodes',
] as const;

function isFile(candidatePath: string): boolean {
    try {
        return fs.statSync(candidatePath, { throwIfNoEntry: false })?.isFile() ?? false;
    } catch {
        return false;
    }
}

function isDirectory(candidatePath: string): boolean {
    try {
        return fs.statSync(candidatePath, { throwIfNoEntry: false })?.isDirectory() ?? false;
    } catch {
        return false;
    }
}

function isMarketplaceRoot(directoryPath: string): boolean {
    return isMarketplaceRepositoryRoot(directoryPath);
}

function hasKnownCapabilityArtifacts(directoryPath: string): boolean {
    return KNOWN_CAPABILITY_ARTIFACT_ROOTS.some(
        (artifactRoot) =>
            isDirectory(path.join(directoryPath, artifactRoot)) ||
            isDirectory(path.join(directoryPath, '.github', artifactRoot)),
    );
}

function isRecognizedReadmePackageRoot(directoryPath: string): boolean {
    if (isMarketplaceRoot(directoryPath)) {
        return false;
    }

    if (!hasValidReadmeDescriptorAtRoot(directoryPath)) {
        return false;
    }

    return (
        isFile(path.join(directoryPath, 'plugin.json')) ||
        hasKnownCapabilityArtifacts(directoryPath)
    );
}

function isPathInside(parentPath: string, candidatePath: string): boolean {
    const relative = path.relative(parentPath, candidatePath);
    return (
        relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative))
    );
}

function isCapabilityDirectory(directory: string): boolean {
    return (
        (isFile(path.join(directory, 'README.md')) && isRecognizedReadmePackageRoot(directory)) ||
        isFile(path.join(directory, 'CAPABILITY.md'))
    );
}

export function findNearestCapabilityDirectories(
    repoRoot: string,
    changedPaths: Iterable<string>,
    isCapability = isCapabilityDirectory,
): string[] {
    // A previous walk in this batch already collected the nearest package
    // above any shared ancestor. Recheck from scratch on the next flush.
    const visited = new Set<string>();
    const directories: string[] = [];
    for (const changedPath of changedPaths) {
        let current = isDirectory(changedPath) ? changedPath : path.dirname(changedPath);
        while (!visited.has(current) && isPathInside(repoRoot, current)) {
            visited.add(current);
            if (isCapability(current)) {
                directories.push(current);
                break;
            }
            current = path.dirname(current);
        }
    }
    return directories.sort((left, right) => left.localeCompare(right));
}

export interface DirtyCapabilityPluginMetadataRepo {
    repoId: string;
    repoRoot: string;
    capabilityDirectoryPaths: string[];
}

export interface CapabilityPluginMetadataSchedulerCoreDeps {
    getDelayMs: () => number;
    isCapabilityDirectory?: (directory: string) => boolean;
    maintainDirtyRepo: (target: DirtyCapabilityPluginMetadataRepo) => Promise<void>;
    logInfo?: (message: string) => void;
    logWarn?: (message: string) => void;
    setTimeoutFn: (callback: () => void, delayMs: number) => unknown;
    clearTimeoutFn: (handle: unknown) => void;
}

export interface CapabilityPluginMetadataSchedulerCore {
    markDirty: (target: { repoId: string; repoRoot: string; changedPath: string }) => void;
    cancel: (repoId: string) => void;
    flush: (repoId: string) => Promise<void>;
    dispose: () => void;
}

interface PendingRepoMaintenance {
    repoId: string;
    repoRoot: string;
    changedPaths: Set<string>;
}

function normalizeDelayMs(value: number): number {
    if (!Number.isFinite(value)) {
        return 5000;
    }

    return Math.max(250, Math.min(60000, Math.trunc(value)));
}

export function createCapabilityPluginMetadataSchedulerCore(
    deps: CapabilityPluginMetadataSchedulerCoreDeps,
): CapabilityPluginMetadataSchedulerCore {
    const pendingByRepoId = new Map<string, PendingRepoMaintenance>();
    const timerByRepoId = new Map<string, unknown>();
    const runningRepoIds = new Set<string>();
    let disposed = false;

    const clearTimer = (repoId: string): void => {
        const handle = timerByRepoId.get(repoId);
        if (handle === undefined) {
            return;
        }

        deps.clearTimeoutFn(handle);
        timerByRepoId.delete(repoId);
    };

    const schedule = (repoId: string): void => {
        if (disposed) {
            return;
        }

        clearTimer(repoId);
        const delayMs = normalizeDelayMs(deps.getDelayMs());
        const handle = deps.setTimeoutFn(() => {
            timerByRepoId.delete(repoId);
            void flush(repoId);
        }, delayMs);
        timerByRepoId.set(repoId, handle);
    };

    const flush = async (repoId: string): Promise<void> => {
        if (disposed) {
            return;
        }

        clearTimer(repoId);

        if (runningRepoIds.has(repoId)) {
            schedule(repoId);
            return;
        }

        const pending = pendingByRepoId.get(repoId);
        if (!pending) {
            return;
        }

        pendingByRepoId.delete(repoId);
        runningRepoIds.add(repoId);

        try {
            await deps.maintainDirtyRepo({
                repoId: pending.repoId,
                repoRoot: pending.repoRoot,
                capabilityDirectoryPaths: findNearestCapabilityDirectories(
                    pending.repoRoot,
                    pending.changedPaths,
                    deps.isCapabilityDirectory,
                ),
            });
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            deps.logWarn?.(
                `Capability plugin metadata maintenance failed for ${repoId}: ${message}`,
            );
        } finally {
            runningRepoIds.delete(repoId);
        }

        if (!disposed && pendingByRepoId.has(repoId)) {
            schedule(repoId);
        }
    };

    return {
        markDirty: ({ repoId, repoRoot, changedPath }) => {
            if (disposed) {
                return;
            }

            let pending = pendingByRepoId.get(repoId);
            if (!pending || pending.repoRoot !== repoRoot) {
                pending = { repoId, repoRoot, changedPaths: new Set<string>() };
                pendingByRepoId.set(repoId, pending);
                deps.logInfo?.(`Capability plugin metadata marked dirty for ${repoId}.`);
            }
            pending.changedPaths.add(changedPath);
            schedule(repoId);
        },
        cancel: (repoId) => {
            clearTimer(repoId);
            pendingByRepoId.delete(repoId);
        },
        flush,
        dispose: () => {
            disposed = true;
            for (const repoId of timerByRepoId.keys()) {
                clearTimer(repoId);
            }
            pendingByRepoId.clear();
            runningRepoIds.clear();
        },
    };
}
