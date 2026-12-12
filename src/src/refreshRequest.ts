import type { RefreshCommandOptions } from './commands/commandHelpers';

export interface RefreshRequest extends RefreshCommandOptions {
    // Multiple explicit rescans can queue while another refresh is in flight.
    discoveryRepoIds?: string[];
}

export function isSelectionRefresh(request: RefreshRequest): boolean {
    return request.selectionOnly === true && request.skipConfigMaintenance === true;
}

export function mergeRefreshCommandOptions(
    current: RefreshRequest,
    next: RefreshRequest,
): RefreshRequest {
    const mergeBoolean = (
        left: boolean | undefined,
        right: boolean | undefined,
    ): boolean | undefined =>
        left === true || right === true
            ? true
            : left === false || right === false
              ? false
              : undefined;

    // A lightweight selection update can share a full refresh, but cannot
    // narrow a pending disk reload or discard another repository's rescan.
    const fullDiscovery = [current, next].some(
        (request) => !request.skipConfigMaintenance && !request.discoveryRepoIds?.length,
    );
    const discoveryRepoIds = fullDiscovery
        ? []
        : Array.from(
              new Set([...(current.discoveryRepoIds ?? []), ...(next.discoveryRepoIds ?? [])]),
          );
    const restricted = [current, next].some(
        (request) => request.skipConfigMaintenance && !isSelectionRefresh(request),
    );
    const selectionOnly = isSelectionRefresh(current) && isSelectionRefresh(next);
    return {
        selectionOnly,
        discoveryRepoIds,
        skipAutoApply: mergeBoolean(current.skipAutoApply, next.skipAutoApply),
        skipBuiltInAutoApply: mergeBoolean(current.skipBuiltInAutoApply, next.skipBuiltInAutoApply),
        skipConfigMaintenance: restricted || selectionOnly,
        skipRepoSync: mergeBoolean(current.skipRepoSync, next.skipRepoSync),
        skipSettingsInjection: mergeBoolean(
            current.skipSettingsInjection,
            next.skipSettingsInjection,
        ),
        skipLoadingState: mergeBoolean(current.skipLoadingState, next.skipLoadingState),
        skipStateChangeEvent: mergeBoolean(current.skipStateChangeEvent, next.skipStateChangeEvent),
        preferStateConfig: current.preferStateConfig === true && next.preferStateConfig === true,
        nonInteractive: mergeBoolean(current.nonInteractive, next.nonInteractive),
        forceDiscovery: mergeBoolean(current.forceDiscovery, next.forceDiscovery),
    };
}
