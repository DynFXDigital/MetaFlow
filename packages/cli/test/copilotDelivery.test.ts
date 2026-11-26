import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createTestWorkspace, runCli, standardConfig } from './helpers';

describe('CLI Copilot repository delivery', () => {
    it('previews, writes, and cleans discoverable project metadata and valid raw hooks', async () => {
        const skill =
            '---\nname: review-team\ndescription: Review team changes\n---\n\nReview the change.\n';
        const hook =
            '{"version":1,"hooks":{"sessionStart":[{"type":"command","bash":"echo ok","powershell":"Write-Output ok"}]}}';
        const ws = createTestWorkspace({
            config: standardConfig({
                fileNamingStrategy: 'original-unless-conflict',
                injection: { skills: 'synchronize', hooks: 'synchronize' },
                synchronization: { copilotNativeHooks: true },
            }),
            layers: {
                'company/core': [
                    { relativePath: 'skills/review-team/SKILL.md', content: skill },
                    { relativePath: 'hooks/check.json', content: hook },
                ],
            },
        });
        const skillPath = path.join(ws.root, '.github/skills/review-team/SKILL.md');
        const hookPath = path.join(ws.root, '.github/hooks/check.json');
        try {
            const preview = await runCli(['preview', '-w', ws.root]);
            assert.equal(preview.exitCode, 0, preview.stderr);
            assert.match(preview.stdout, /hooks\/check\.json/);
            assert.equal(fs.existsSync(hookPath), false);

            const applied = await runCli(['apply', '-w', ws.root]);
            assert.equal(applied.exitCode, 0, applied.stderr);
            assert.equal(fs.readFileSync(hookPath, 'utf8'), hook);
            assert.ok(fs.readFileSync(skillPath, 'utf8').startsWith(skill));
            const status = await runCli(['status', '--json', '-w', ws.root]);
            assert.equal(status.exitCode, 0, status.stderr);
            assert.deepEqual(JSON.parse(status.stdout).copilot.routes, [
                { artifact: 'hooks', route: 'repository', files: 1 },
                { artifact: 'skills', route: 'repository', files: 1 },
            ]);

            const cleaned = await runCli(['clean', '-w', ws.root]);
            assert.equal(cleaned.exitCode, 0, cleaned.stderr);
            assert.equal(fs.existsSync(hookPath), false);
            assert.equal(fs.existsSync(skillPath), false);
        } finally {
            ws.cleanup();
        }
    });
});
