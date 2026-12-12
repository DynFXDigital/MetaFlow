import type { ManagedViewsState } from './commands/commandHelpers';

/** Share the current modes across tree requests. Only external file events wait. */
export function createManagedViewModes(
    read: () => ManagedViewsState,
    changed: (
        key: keyof ManagedViewsState,
        value: ManagedViewsState[keyof ManagedViewsState],
    ) => void,
) {
    let current: ManagedViewsState | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = (): void => {
        clearTimeout(timer);
        timer = undefined;
    };
    const sync = (next = read()): void => {
        cancel();
        const before = current;
        current = next;
        for (const key of ['filesViewMode', 'layersViewMode'] as const) {
            if (before?.[key] !== next[key]) {
                changed(key, next[key]);
            }
        }
    };
    return {
        get current(): ManagedViewsState {
            return (current ??= read());
        },
        sync,
        schedule: () => {
            cancel();
            timer = setTimeout(sync, 75);
        },
        dispose: cancel,
    };
}
