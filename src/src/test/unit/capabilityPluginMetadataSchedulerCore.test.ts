import * as assert from 'assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS,
    createCapabilityPluginMetadataSchedulerCore,
    DirtyCapabilityPluginMetadataRepo,
    findNearestCapabilityDirectories,
} from '../../capabilityPluginMetadataSchedulerCore';

suite('Capability plugin metadata scheduler core', () => {
    test('watches README and resolves README packages before legacy fallback', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-scheduler-'));
        try {
            const readmePackage = path.join(repoRoot, 'packages', 'readme-package');
            const legacyPackage = path.join(repoRoot, 'packages', 'legacy-package');
            fs.mkdirSync(path.join(readmePackage, '.github', 'instructions'), {
                recursive: true,
            });
            fs.mkdirSync(path.join(readmePackage, 'nested'), { recursive: true });
            fs.mkdirSync(path.join(legacyPackage, 'nested'), { recursive: true });
            fs.writeFileSync(
                path.join(readmePackage, 'README.md'),
                [
                    '---',
                    'id: 123e4567-e89b-42d3-a456-426614174000',
                    'name: README package',
                    'description: A valid package descriptor.',
                    '---',
                    '',
                    '# README package',
                ].join('\n'),
                'utf-8',
            );
            fs.writeFileSync(
                path.join(legacyPackage, 'CAPABILITY.md'),
                '# Legacy package\n',
                'utf-8',
            );

            const ordinaryRepo = path.join(repoRoot, 'ordinary-repo');
            fs.mkdirSync(path.join(ordinaryRepo, 'docs', 'reference'), { recursive: true });
            fs.writeFileSync(
                path.join(ordinaryRepo, 'README.md'),
                '# Ordinary repository documentation\n',
                'utf-8',
            );
            fs.writeFileSync(
                path.join(ordinaryRepo, 'docs', 'reference', 'note.md'),
                '# Note\n',
                'utf-8',
            );

            assert.ok(CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS.includes('**/README.md'));
            assert.ok(CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS.includes('**/CAPABILITY.md'));
            assert.ok(CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS.includes('**/plugin.json'));
            assert.strictEqual(
                new Set(CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS).size,
                CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS.length,
            );
            const watchPatterns: readonly string[] = CAPABILITY_PLUGIN_METADATA_WATCH_PATTERNS;
            assert.ok(!watchPatterns.includes('**/.github/instructions/**'));
            assert.ok(!watchPatterns.includes('**/.github/commands/**'));
            assert.ok(!watchPatterns.includes('**/.github/skills/**'));
            assert.ok(!watchPatterns.includes('**/.github/agents/**'));
            assert.deepStrictEqual(
                findNearestCapabilityDirectories(repoRoot, [
                    path.join(readmePackage, 'nested', 'changed.md'),
                    path.join(legacyPackage, 'nested', 'changed.md'),
                    path.join(ordinaryRepo, 'docs', 'reference', 'note.md'),
                    readmePackage,
                ]),
                [legacyPackage, readmePackage],
            );
            assert.deepStrictEqual(
                findNearestCapabilityDirectories(repoRoot, [
                    path.join(ordinaryRepo, 'docs', 'reference', 'note.md'),
                ]),
                [],
            );
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    test('does not treat a marketplace README as a package root', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-marketplace-scheduler-'));
        try {
            fs.mkdirSync(path.join(repoRoot, '.github', 'plugin'), { recursive: true });
            fs.writeFileSync(
                path.join(repoRoot, 'README.md'),
                [
                    '---',
                    'name: Plugin Marketplace',
                    'description: Marketplace overview.',
                    '---',
                ].join('\n'),
                'utf-8',
            );
            fs.writeFileSync(path.join(repoRoot, 'plugin.json'), '{}', 'utf-8');
            fs.writeFileSync(
                path.join(repoRoot, '.github', 'plugin', 'marketplace.json'),
                '{}',
                'utf-8',
            );

            assert.deepStrictEqual(findNearestCapabilityDirectories(repoRoot, [repoRoot]), []);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    test('resolves directories and deleted files against the current nearest descriptor', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-directory-'));
        try {
            const outer = path.join(repo, 'outer');
            const inner = path.join(outer, 'skills', 'inner');
            const deletedFile = path.join(inner, 'skills', 'removed.md');
            fs.mkdirSync(inner, { recursive: true });
            fs.writeFileSync(path.join(outer, 'CAPABILITY.md'), '# Outer');
            fs.writeFileSync(path.join(inner, 'CAPABILITY.md'), '# Inner');
            assert.deepStrictEqual(findNearestCapabilityDirectories(repo, [inner]), [inner]);
            assert.deepStrictEqual(findNearestCapabilityDirectories(repo, [deletedFile]), [inner]);
            fs.unlinkSync(path.join(inner, 'CAPABILITY.md'));
            assert.deepStrictEqual(findNearestCapabilityDirectories(repo, [deletedFile]), [outer]);
            fs.unlinkSync(path.join(outer, 'CAPABILITY.md'));
            // No known target means the caller will rediscover the repository.
            assert.deepStrictEqual(findNearestCapabilityDirectories(repo, [deletedFile]), []);
        } finally {
            fs.rmSync(repo, { recursive: true, force: true });
        }
    });

    test('a 500-event burst logs once and probes shared directories once, only at flush', async () => {
        const repo = { repoId: 'metadata', repoRoot: '/repo' };
        const probes: string[] = [];
        const maintained: DirtyCapabilityPluginMetadataRepo[] = [];
        let logs = 0;
        const scheduler = createCapabilityPluginMetadataSchedulerCore({
            getDelayMs: () => 5000,
            isCapabilityDirectory: (directory) => {
                probes.push(directory);
                return directory === '/repo/package';
            },
            maintainDirtyRepo: async (target) => {
                maintained.push(target);
            },
            logInfo: () => logs++,
            setTimeoutFn: () => 1,
            clearTimeoutFn: () => {},
        });

        for (let i = 0; i < 500; i++) {
            scheduler.markDirty({ ...repo, changedPath: `/repo/package/skills/docs/${i % 50}.md` });
        }
        assert.strictEqual(logs, 1);
        assert.deepStrictEqual(probes, []);
        await scheduler.flush(repo.repoId);
        assert.deepStrictEqual(probes, [
            '/repo/package/skills/docs',
            '/repo/package/skills',
            '/repo/package',
        ]);
        assert.deepStrictEqual(maintained, [
            { ...repo, capabilityDirectoryPaths: ['/repo/package'] },
        ]);

        scheduler.markDirty({ ...repo, changedPath: '/repo/package/skills/docs/0.md' });
        await scheduler.flush(repo.repoId);
        assert.strictEqual(logs, 2);
        assert.strictEqual(probes.length, 6);
        scheduler.dispose();
    });

    test('removed and replaced repositories discard pending paths and timers', async () => {
        const maintained: DirtyCapabilityPluginMetadataRepo[] = [];
        const probes: string[] = [];
        const cleared: unknown[] = [];
        const scheduler = createCapabilityPluginMetadataSchedulerCore({
            getDelayMs: () => 5000,
            isCapabilityDirectory: (directory) => {
                probes.push(directory);
                return true;
            },
            maintainDirtyRepo: async (target) => {
                maintained.push(target);
            },
            setTimeoutFn: () => 1,
            clearTimeoutFn: (handle) => cleared.push(handle),
        });
        const old = { repoId: 'metadata', repoRoot: '/old', changedPath: '/old/p/README.md' };
        scheduler.markDirty(old);
        scheduler.cancel('metadata');
        assert.deepStrictEqual(cleared, [1]);
        await scheduler.flush('metadata');
        assert.deepStrictEqual(maintained, []);

        scheduler.markDirty(old);
        scheduler.markDirty({
            repoId: 'metadata',
            repoRoot: '/new',
            changedPath: '/new/p/README.md',
        });
        await scheduler.flush('metadata');
        assert.deepStrictEqual(probes, ['/new/p']);
        assert.deepStrictEqual(maintained, [
            { repoId: 'metadata', repoRoot: '/new', capabilityDirectoryPaths: ['/new/p'] },
        ]);
        scheduler.dispose();
    });

    test('debounces dirty repo maintenance and keeps latest capability set', async () => {
        const callbacks: Array<() => void> = [];
        const cleared = new Set<number>();
        const maintained: DirtyCapabilityPluginMetadataRepo[] = [];

        const scheduler = createCapabilityPluginMetadataSchedulerCore({
            getDelayMs: () => 5000,
            isCapabilityDirectory: () => true,
            maintainDirtyRepo: async (target) => {
                maintained.push(target);
            },
            setTimeoutFn: (callback) => {
                callbacks.push(callback);
                return callbacks.length - 1;
            },
            clearTimeoutFn: (handle) => {
                cleared.add(handle as number);
            },
        });

        scheduler.markDirty({
            repoId: 'metadata',
            repoRoot: '/repo',
            changedPath: '/repo/capabilities/first/README.md',
        });
        scheduler.markDirty({
            repoId: 'metadata',
            repoRoot: '/repo',
            changedPath: '/repo/capabilities/second/README.md',
        });

        assert.deepStrictEqual(Array.from(cleared), [0]);
        assert.strictEqual(maintained.length, 0);

        await scheduler.flush('metadata');

        assert.strictEqual(maintained.length, 1);
        assert.deepStrictEqual(maintained[0], {
            repoId: 'metadata',
            repoRoot: '/repo',
            capabilityDirectoryPaths: ['/repo/capabilities/first', '/repo/capabilities/second'],
        });

        scheduler.dispose();
    });

    test('reschedules dirty repo changes that arrive while maintenance is running', async () => {
        const callbacks: Array<() => void> = [];
        let releaseMaintenance: (() => void) | undefined;
        const maintained: DirtyCapabilityPluginMetadataRepo[] = [];

        const scheduler = createCapabilityPluginMetadataSchedulerCore({
            getDelayMs: () => 5000,
            isCapabilityDirectory: () => true,
            maintainDirtyRepo: async (target) => {
                maintained.push(target);
                if (maintained.length === 1) {
                    await new Promise<void>((resolve) => {
                        releaseMaintenance = resolve;
                    });
                }
            },
            setTimeoutFn: (callback) => {
                callbacks.push(callback);
                return callbacks.length - 1;
            },
            clearTimeoutFn: () => {},
        });

        scheduler.markDirty({
            repoId: 'metadata',
            repoRoot: '/repo',
            changedPath: '/repo/capabilities/first/README.md',
        });

        const firstFlush = scheduler.flush('metadata');
        await Promise.resolve();

        scheduler.markDirty({
            repoId: 'metadata',
            repoRoot: '/repo',
            changedPath: '/repo/capabilities/second/README.md',
        });

        assert.strictEqual(maintained.length, 1);
        releaseMaintenance?.();
        await firstFlush;

        assert.strictEqual(callbacks.length, 3);
        await scheduler.flush('metadata');

        assert.strictEqual(maintained.length, 2);
        assert.deepStrictEqual(maintained[1].capabilityDirectoryPaths, [
            '/repo/capabilities/second',
        ]);

        scheduler.dispose();
    });
});
