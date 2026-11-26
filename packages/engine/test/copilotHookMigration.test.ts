import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    apply,
    checkDrift,
    clean,
    collectCopilotHookMigrationWarnings,
    computeSettingsEntries,
    loadManagedState,
    planSynchronization,
} from '../src';
import type { EffectiveFile } from '../src';

const hook = {
    version: 1,
    hooks: { sessionStart: [{ type: 'command', exec: 'node', args: ['.github/hooks/probe.cjs'] }] },
};

describe('Copilot hook migration', () => {
    let workspaceRoot: string;

    beforeEach(() => {
        workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-copilot-hooks-'));
    });

    afterEach(() => {
        fs.rmSync(workspaceRoot, { recursive: true, force: true });
    });

    function put(relativePath: string, contents: string | Buffer): string {
        const filePath = path.join(workspaceRoot, relativePath);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, contents);
        return filePath;
    }

    function source(
        relativePath: string,
        contents: string | Buffer,
        classification: EffectiveFile['classification'] = 'synchronized',
    ): EffectiveFile {
        return {
            relativePath,
            sourceLayer: 'capability',
            sourcePath: put(`metadata/${relativePath}`, contents),
            classification,
        };
    }

    it('separates deprecated Apply paths from Local hook injection and undiscoverable root files', () => {
        const effectiveFiles = [
            source('hooks/local.json', JSON.stringify(hook), 'settings'),
            source('hooks.json', JSON.stringify(hook)),
            source('hooks/native.json', JSON.stringify(hook)),
        ];
        assert.deepStrictEqual(
            collectCopilotHookMigrationWarnings(
                effectiveFiles,
                workspaceRoot,
                {
                    hooks: { preApply: 'scripts/pre.sh', postApply: 'scripts/post.sh' },
                    synchronization: { copilotNativeHooks: true },
                },
                { managedHooksOnly: true },
            ).map((warning) => warning.code),
            [
                'COPILOT_HOOK_LEGACY_APPLY_PATH',
                'COPILOT_HOOK_LEGACY_APPLY_PATH',
                'COPILOT_HOOK_LOCAL_LOCATION',
                'COPILOT_HOOK_NATIVE_PATH_UNDISCOVERABLE',
                'COPILOT_HOOK_REPOSITORY_POLICY',
            ],
        );
        assert.strictEqual(fs.existsSync(path.join(workspaceRoot, '.github')), false);
    });

    it('delivers reviewed hooks and dependencies byte-for-byte and preserves edits on cleanup', () => {
        const json = JSON.stringify({ ...hook, disableAllHooks: true });
        const script = Buffer.from('console.log("{}");');
        const binary = Buffer.from([0x00, 0xff, 0x01]);
        const effectiveFiles = [
            source('.github/hooks/probe.json', json),
            source('.github/hooks/probe.cjs', script),
            source('.github/hooks/dependencies/probe.bin', binary),
        ];
        const options = { workspaceRoot, effectiveFiles, copilotNativeHooks: true };
        assert.deepStrictEqual(
            planSynchronization(options).synchronizedFiles.map(
                (file) => file.destinationRelativePath,
            ),
            ['hooks/probe.json', 'hooks/probe.cjs', 'hooks/dependencies/probe.bin'],
        );
        assert.deepStrictEqual(apply(options).written, [
            'hooks/probe.cjs',
            'hooks/dependencies/probe.bin',
            'hooks/probe.json',
        ]);
        assert.strictEqual(
            fs.readFileSync(path.join(workspaceRoot, '.github/hooks/probe.json'), 'utf8'),
            json,
        );
        assert.deepStrictEqual(
            fs.readFileSync(path.join(workspaceRoot, '.github/hooks/probe.cjs')),
            script,
        );
        assert.deepStrictEqual(
            fs.readFileSync(path.join(workspaceRoot, '.github/hooks/dependencies/probe.bin')),
            binary,
        );
        assert.strictEqual(
            loadManagedState(workspaceRoot).files['hooks/probe.json'].contentHashMode,
            'raw',
        );
        assert.deepStrictEqual(apply(options).written, []);

        const userEdit = put('.github/hooks/probe.json', '{"version":1,"hooks":{}}');
        const userFile = put('.github/hooks/unmanaged.json', '{}');
        assert.strictEqual(
            checkDrift(
                workspaceRoot,
                '.github',
                'hooks/probe.json',
                loadManagedState(workspaceRoot),
            ).status,
            'drifted',
        );
        assert.deepStrictEqual(clean(workspaceRoot).skipped.sort(), [
            'hooks/dependencies/probe.bin',
            'hooks/probe.cjs',
            'hooks/probe.json',
        ]);
        assert.ok(fs.existsSync(userEdit));
        assert.ok(fs.existsSync(userFile));
        assert.strictEqual(
            fs.existsSync(path.join(workspaceRoot, '.github/hooks/probe.cjs')),
            true,
        );
    });

    it('requires an explicit native opt-in and rejects legacy event and disabled-entry ambiguity', () => {
        const local = source(
            'hooks/probe.json',
            JSON.stringify({
                version: 1,
                hooks: { SessionStart: [{ type: 'command', command: 'node local.cjs' }] },
            }),
        );
        assert.throws(
            () =>
                planSynchronization({
                    workspaceRoot,
                    effectiveFiles: [local],
                    copilotNativeHooks: true,
                }),
            /camelCase Copilot events/,
        );
        assert.strictEqual(
            planSynchronization({ workspaceRoot, effectiveFiles: [local] }).synchronizedFiles[0]
                .destinationRelativePath,
            'hooks/_default-capability__probe.json',
        );

        const disabled = source(
            'hooks/disabled.json',
            JSON.stringify({
                version: 1,
                hooks: {
                    sessionStart: [{ type: 'command', command: 'node local.cjs', enabled: false }],
                },
            }),
        );
        assert.throws(
            () => apply({ workspaceRoot, effectiveFiles: [disabled], copilotNativeHooks: true }),
            /entry-level enablement/,
        );
        assert.strictEqual(fs.existsSync(path.join(workspaceRoot, '.github')), false);
    });

    it('rejects existing user destinations and duplicate repository hook commands', () => {
        const effectiveFiles = [source('hooks/probe.json', JSON.stringify(hook))];
        const options = { workspaceRoot, effectiveFiles, copilotNativeHooks: true };
        const userFile = put('.github/hooks/probe.json', '{}');
        assert.throws(
            () => apply({ ...options, force: true }),
            /Unmanaged destination already exists/,
        );
        assert.strictEqual(fs.readFileSync(userFile, 'utf8'), '{}');
        fs.unlinkSync(userFile);

        put(
            '.github/hooks/existing.json',
            JSON.stringify({
                version: 1,
                hooks: { SessionStart: [{ args: ['.github/hooks/probe.cjs'], exec: 'node' }] },
            }),
        );
        assert.throws(() => planSynchronization(options), /duplicate repository commands/);
        assert.strictEqual(fs.existsSync(userFile), false);
    });

    it('keeps a registered plugin hook in one delivery source', () => {
        const effectiveFiles = [
            source('hooks/hooks.json', JSON.stringify(hook)),
            source('plugin.json', '{"name":"capability"}', 'plugin'),
        ];
        assert.throws(
            () => planSynchronization({ workspaceRoot, effectiveFiles, copilotNativeHooks: true }),
            /from a registered plugin/,
        );
    });

    it('does not add native configurations or supporting scripts to Local hook locations', () => {
        const native: EffectiveFile = {
            ...source('hooks/native.json', JSON.stringify(hook), 'settings'),
            sourcePath: put('.github/hooks/native.json', JSON.stringify(hook)),
        };
        const assets = [native, source('hooks/native.cjs', '', 'settings')];
        assert.deepStrictEqual(computeSettingsEntries(assets, workspaceRoot, {}), []);
    });

    it('rejects linked destinations and retains existing files when a managed hook directory is linked', () => {
        const effectiveFiles = [source('hooks/probe.json', JSON.stringify(hook))];
        const options = { workspaceRoot, effectiveFiles, copilotNativeHooks: true };
        const hookDirectory = path.join(workspaceRoot, '.github', 'hooks');
        const movedDirectory = path.join(workspaceRoot, '.github', 'moved-hooks');
        assert.deepStrictEqual(apply(options).written, ['hooks/probe.json']);
        fs.renameSync(hookDirectory, movedDirectory);
        fs.symlinkSync(
            movedDirectory,
            hookDirectory,
            process.platform === 'win32' ? 'junction' : 'dir',
        );
        assert.throws(() => planSynchronization(options), /without symbolic links/);
        assert.deepStrictEqual(clean(workspaceRoot).skipped, ['hooks/probe.json']);
        assert.strictEqual(fs.existsSync(path.join(movedDirectory, 'probe.json')), true);
    });
});
