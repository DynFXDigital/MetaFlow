import * as assert from 'assert';
import { LAYER_TREE_CHECKBOX_IDLE_REFRESH_OPTIONS as selection } from '../../layerTreeCheckboxIdleRefresh';
import { isSelectionRefresh, mergeRefreshCommandOptions as merge } from '../../refreshRequest';

suite('Refresh request merging', () => {
    test('a full disk reload wins over a queued checkbox update in either order', () => {
        assert.ok(isSelectionRefresh(merge(selection, selection)));
        for (const batch of [merge(selection, {}), merge({}, selection)]) {
            assert.ok(!isSelectionRefresh(batch));
            assert.ok(!batch.skipConfigMaintenance);
            assert.ok(!batch.preferStateConfig);
        }
    });

    test('retains targeted rescans without narrowing a full refresh', () => {
        const first = { discoveryRepoIds: ['one'], forceDiscovery: true };
        const second = { discoveryRepoIds: ['two'], forceDiscovery: true };
        const combined = merge(merge(first, selection), merge(first, second));
        assert.deepStrictEqual(combined.discoveryRepoIds, ['one', 'two']);
        assert.ok(!combined.skipConfigMaintenance);
        assert.deepStrictEqual(merge(combined, {}).discoveryRepoIds, []);
    });

    test('keeps an explicit maintenance restriction during background refreshes', () => {
        const restricted = { skipConfigMaintenance: true, skipAutoApply: true };
        const combined = merge({}, merge(selection, restricted));
        assert.ok(combined.skipConfigMaintenance);
        assert.ok(combined.skipAutoApply);
    });
});
