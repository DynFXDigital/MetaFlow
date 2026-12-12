import * as assert from 'assert';
import { createManagedViewModes } from '../../managedViewModes';
import type { ManagedViewsState } from '../../commands/commandHelpers';

suite('Managed view mode updates', () => {
    test('uses one state read for expanded nodes and updates only the changed view', () => {
        let reads = 0;
        const changes: string[] = [];
        const modes = createManagedViewModes(
            () => {
                reads++;
                return { filesViewMode: 'unified', layersViewMode: 'tree' };
            },
            (key, mode) => changes.push(key + '=' + mode),
        );
        modes.sync();
        assert.deepStrictEqual(changes, ['filesViewMode=unified', 'layersViewMode=tree']);
        changes.length = 0;
        for (let i = 0; i < 50; i++) {
            assert.strictEqual(modes.current.layersViewMode, 'tree');
        }
        modes.sync({ ...modes.current, layersViewMode: 'flat' });
        modes.sync({ ...modes.current, layersViewMode: 'flat' });
        assert.deepStrictEqual(changes, ['layersViewMode=flat']);
        assert.strictEqual(reads, 1);
        modes.dispose();
    });

    test('coalesces state writes, reads the last value and cancels on disposal', async () => {
        let reads = 0;
        let disk: ManagedViewsState = { filesViewMode: 'unified', layersViewMode: 'tree' };
        const changes: string[] = [];
        const modes = createManagedViewModes(
            () => {
                reads++;
                return disk;
            },
            (key) => changes.push(key),
        );
        modes.sync(disk);
        changes.length = 0;
        for (let i = 0; i < 50; i++) {
            modes.schedule();
        }
        disk = { ...disk, filesViewMode: 'repoTree' };
        assert.strictEqual(reads, 0);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepStrictEqual(changes, ['filesViewMode']);
        assert.strictEqual(modes.current.filesViewMode, 'repoTree');
        modes.schedule();
        modes.dispose();
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.strictEqual(reads, 1);
    });
});
