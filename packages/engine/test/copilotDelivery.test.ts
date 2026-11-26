import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describeCopilotDelivery, parseCopilotPluginInventory } from '../src';
import type { EffectiveFile } from '../src';

function artifact(
    relativePath: string,
    classification: EffectiveFile['classification'],
    root = '',
): EffectiveFile {
    return {
        relativePath,
        sourcePath: path.join(root, relativePath),
        sourceLayer: 'primary/capability',
        classification,
    };
}

describe('Copilot delivery', () => {
    it('distinguishes native, editor, and Local-only delivery and requires an exact skill name', () => {
        const files = [
            artifact('skills/example/SKILL.md', 'synchronized'),
            artifact('instructions/team.instructions.md', 'settings'),
            artifact('prompts/team.prompt.md', 'synchronized'),
            artifact('hooks/example.json', 'settings'),
        ];
        const config = { fileNamingStrategy: 'original-unless-conflict' as const };
        assert.deepEqual(describeCopilotDelivery(files, { config }).routes, [
            { artifact: 'hooks', route: 'local-only', files: 1 },
            { artifact: 'instructions', route: 'editor', files: 1 },
            { artifact: 'prompts', route: 'local-only', files: 1 },
            { artifact: 'skills', route: 'repository', files: 1 },
        ]);
        assert.equal(describeCopilotDelivery(files).routes.at(-1)?.route, 'unsupported');
    });

    it('correlates explicit CLI evidence only with a matching marketplace and package root', () => {
        const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'metaflow-copilot-delivery-'));
        try {
            const root = path.join(repo, 'capability');
            fs.mkdirSync(root);
            fs.mkdirSync(path.join(repo, '.github/plugin'), { recursive: true });
            fs.writeFileSync(path.join(root, 'plugin.json'), '{"name":"team"}');
            fs.writeFileSync(
                path.join(repo, '.github/plugin/marketplace.json'),
                '{"name":"approved","plugins":[{"name":"team","source":"./capability"}]}',
            );
            const files = [artifact('skills/team/SKILL.md', 'plugin', root)];
            const cliInventory = parseCopilotPluginInventory(
                '[{"name":"team","marketplace":"other","enabled":true},{"name":"team","marketplace":"approved","enabled":false}]',
            );
            const report = describeCopilotDelivery(files, {
                cliInventory,
                editorPluginsEnabled: false,
            });
            assert.deepEqual(report.plugins, [
                {
                    root,
                    layers: ['primary/capability'],
                    name: 'team',
                    marketplaceId: 'team@approved',
                    vsCode: 'disabled-in-editor',
                    cli: 'disabled',
                    app: 'unknown',
                },
            ]);
            assert.equal(describeCopilotDelivery(files).plugins[0].cli, 'unknown');
            assert.equal(
                describeCopilotDelivery(files, {
                    cliInventory: cliInventory.slice(0, 1),
                }).plugins[0].cli,
                'not-listed',
            );
            assert.throws(() => parseCopilotPluginInventory('[{"name":"team","enabled":"true"}]'));
        } finally {
            fs.rmSync(repo, { recursive: true, force: true });
        }
    });
});
