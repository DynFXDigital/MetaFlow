import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { planCopilotPromptMigration } from '../src/commands/planCopilotPrompts';
import { createTestWorkspace, runCli, standardConfig, TestWorkspace } from './helpers';

describe('CLI: plan-copilot-prompts', () => {
    let workspace: TestWorkspace;

    afterEach(() => workspace?.cleanup());

    it('plans active regular and Copilot-client prompts without writing and discloses loss risks', async () => {
        const sourcePrompt = [
            '---',
            'agent: agent',
            'model: gpt-5',
            "tools: ['read', 'search']",
            "argument-hint: '[scope]'",
            '---',
            '',
            'Review ${input:scope:Target scope} with #file:docs/current.md and [guide](references/guide.md).',
        ].join('\n');
        const existingSkill =
            '---\nname: metaflow-capability-review\ndescription: Existing skill\n---\n';
        workspace = createTestWorkspace({
            config: standardConfig(),
            layers: {
                'company/core': [
                    {
                        relativePath: 'prompts/metaflow-review-layer.prompt.md',
                        content: sourcePrompt,
                    },
                    {
                        relativePath: 'com.github.copilot/prompts/metaflow-review-layer.prompt.md',
                        content: '# Client prompt\n',
                    },
                    {
                        relativePath: 'skills/metaflow-capability-review/SKILL.md',
                        content: existingSkill,
                    },
                    { relativePath: 'instructions/not-a-prompt.md', content: '# Instructions\n' },
                ],
            },
        });
        const sourcePath = path.join(
            workspace.metadataRepo,
            'company/core/prompts/metaflow-review-layer.prompt.md',
        );
        const existingSkillPath = path.join(
            workspace.metadataRepo,
            'company/core/skills/metaflow-capability-review/SKILL.md',
        );
        const sourceBefore = fs.readFileSync(sourcePath, 'utf-8');
        const skillBefore = fs.readFileSync(existingSkillPath, 'utf-8');

        const result = await runCli(['plan-copilot-prompts', '--json', '-w', workspace.root]);

        assert.strictEqual(result.exitCode, 0, result.stderr);
        const plan = JSON.parse(result.stdout) as {
            readOnly: boolean;
            proposals: Array<{
                sourcePath: string;
                targetSkillName: string;
                proposedSkillPath: string;
                existingDestination: { relativePath: string } | null;
                frontmatter: {
                    agent: string | null;
                    model: string | null;
                    tools: string | null;
                    argumentHint: string | null;
                    inputVariables: string[];
                    relativeReferences: string[];
                };
            }>;
            duplicateProposals: Array<{ targetSkillName: string; sourcePaths: string[] }>;
        };

        assert.strictEqual(plan.readOnly, true);
        assert.strictEqual(plan.proposals.length, 2);
        const repositoryPrompt = plan.proposals.find(
            (proposal) => proposal.sourcePath === 'prompts/metaflow-review-layer.prompt.md',
        );
        assert.ok(repositoryPrompt, 'expected the active repository prompt');
        assert.strictEqual(repositoryPrompt.targetSkillName, 'metaflow-capability-review');
        assert.strictEqual(
            repositoryPrompt.proposedSkillPath,
            'skills/metaflow-capability-review/SKILL.md',
        );
        assert.strictEqual(
            repositoryPrompt.existingDestination?.relativePath,
            'skills/metaflow-capability-review/SKILL.md',
        );
        assert.deepStrictEqual(repositoryPrompt.frontmatter, {
            agent: 'agent',
            model: 'gpt-5',
            tools: "['read', 'search']",
            argumentHint: '[scope]',
            inputVariables: ['scope'],
            relativeReferences: ['docs/current.md', 'references/guide.md'],
        });
        assert.ok(
            plan.proposals.some(
                (proposal) =>
                    proposal.sourcePath ===
                    'com.github.copilot/prompts/metaflow-review-layer.prompt.md',
            ),
            'expected the active Copilot client-extension prompt',
        );
        assert.deepStrictEqual(plan.duplicateProposals, [
            {
                targetSkillName: 'metaflow-capability-review',
                sourcePaths: [
                    'com.github.copilot/prompts/metaflow-review-layer.prompt.md',
                    'prompts/metaflow-review-layer.prompt.md',
                ],
            },
        ]);
        assert.strictEqual(fs.readFileSync(sourcePath, 'utf-8'), sourceBefore);
        assert.strictEqual(fs.readFileSync(existingSkillPath, 'utf-8'), skillBefore);
    });

    it('excludes inactive, nonprompt, and absent files from deterministic plans', () => {
        const missingPath = path.join(process.cwd(), 'does-not-exist.prompt.md');
        const plan = planCopilotPromptMigration('/workspace', 'lean', [
            {
                relativePath: 'instructions/not-a-prompt.md',
                sourcePath: missingPath,
                sourceLayer: 'primary/company/core',
                classification: 'settings',
            },
            {
                relativePath: 'prompts/missing.prompt.md',
                sourcePath: missingPath,
                sourceLayer: 'primary/company/core',
                classification: 'settings',
            },
        ]);

        assert.deepStrictEqual(plan.proposals, []);
        assert.deepStrictEqual(plan.duplicateProposals, []);
        assert.strictEqual(plan.activeProfile, 'lean');
    });
});
