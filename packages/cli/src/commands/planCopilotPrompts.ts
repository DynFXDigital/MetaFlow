import * as fs from 'fs';
import * as path from 'path';
import { Command } from 'commander';
import { parseFrontmatter } from '@metaflow/engine';
import type { EffectiveFile } from '@metaflow/engine';
import { getWorkspaceRoot, loadConfigOrExit, resolveWorkspaceArtifacts } from './common';

const PROMPT_PATH_PATTERN =
    /^(?:\.github\/)?(?:com\.github\.copilot\/)?prompts\/(.+\.prompt\.md)$/i;

const BUILT_IN_PROMPT_SKILL_TARGETS: Readonly<Record<string, string>> = {
    'metaflow-reconcile-ai-metadata': 'metaflow-linked-metadata-reconciliation',
    'metaflow-review-layer': 'metaflow-capability-review',
    'review-metadata-authoring-capability': 'metaflow-metadata-authoring-refresh',
    'create-repo-manifest': 'metaflow-repository-manifest',
    'create-agents-md': 'metaflow-agents-guide',
};

export interface PromptFrontmatterDisclosure {
    agent: string | null;
    model: string | null;
    tools: string | null;
    argumentHint: string | null;
    inputVariables: string[];
    relativeReferences: string[];
}

export interface PromptSkillDestination {
    relativePath: string;
    sourcePath: string;
    sourceLayer: string;
    sourceRepo?: string;
}

export interface CopilotPromptMigrationProposal {
    sourcePath: string;
    sourceFile: string;
    sourceLayer: string;
    sourceRepo?: string;
    targetSkillName: string;
    proposedSkillPath: string;
    existingDestination: PromptSkillDestination | null;
    frontmatter: PromptFrontmatterDisclosure;
}

export interface DuplicatePromptSkillProposal {
    targetSkillName: string;
    sourcePaths: string[];
}

export interface CopilotPromptMigrationPlan {
    readonly readOnly: true;
    readonly workspaceRoot: string;
    readonly activeProfile?: string;
    readonly proposals: CopilotPromptMigrationProposal[];
    readonly duplicateProposals: DuplicatePromptSkillProposal[];
}

function uniqueSorted(values: Iterable<string>): string[] {
    return Array.from(new Set(values)).sort((left, right) => left.localeCompare(right));
}

function normalizeSkillName(value: string): string {
    const normalized = value
        .replace(/\.prompt\.md$/i, '')
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase()
        .slice(0, 64)
        .replace(/-+$/, '');
    return normalized || 'migrated-prompt';
}

function promptStem(relativePath: string): string | undefined {
    const match = relativePath.replace(/\\/g, '/').match(PROMPT_PATH_PATTERN);
    return match?.[1].replace(/\.prompt\.md$/i, '');
}

function collectInputVariables(content: string): string[] {
    const values: string[] = [];
    const pattern = /\$\{input:([^}:]+)(?::[^}]*)?\}/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
        values.push(match[1]);
    }
    return uniqueSorted(values);
}

function isRelativeReference(value: string): boolean {
    const trimmed = value.trim();
    return (
        trimmed.length > 0 &&
        !trimmed.startsWith('/') &&
        !trimmed.startsWith('#') &&
        !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    );
}

function collectRelativeReferences(content: string): string[] {
    const values: string[] = [];
    const fileReferencePattern = /#file:([^\s)`\]}]+)/g;
    const markdownLinkPattern = /\]\(([^)\s]+)(?:\s+['"][^)]*['"])?\)/g;

    for (const pattern of [fileReferencePattern, markdownLinkPattern]) {
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(content)) !== null) {
            if (isRelativeReference(match[1])) {
                values.push(match[1]);
            }
        }
    }
    return uniqueSorted(values);
}

function discloseFrontmatter(content: string): PromptFrontmatterDisclosure {
    const fields = parseFrontmatter(content)?.fields ?? {};
    // The shared scalar parser returns an empty value for block-style YAML.
    // Keep the disclosure actionable rather than treating a declared field as absent.
    const valueFor = (field: string): string | null => {
        const value = fields[field];
        return value === undefined
            ? null
            : value || '(declared without a scalar value; inspect source)';
    };
    return {
        agent: valueFor('agent'),
        model: valueFor('model'),
        tools: valueFor('tools'),
        argumentHint: valueFor('argument-hint'),
        inputVariables: collectInputVariables(content),
        relativeReferences: collectRelativeReferences(content),
    };
}

function toDestination(file: EffectiveFile): PromptSkillDestination {
    return {
        relativePath: file.relativePath,
        sourcePath: file.sourcePath,
        sourceLayer: file.sourceLayer,
        ...(file.sourceRepo ? { sourceRepo: file.sourceRepo } : {}),
    };
}

/**
 * Build a deterministic, read-only prompt-to-skill proposal from active files.
 * Files that no longer exist or are not recognized prompt paths are excluded.
 */
export function planCopilotPromptMigration(
    workspaceRoot: string,
    activeProfile: string | undefined,
    effectiveFiles: readonly EffectiveFile[],
): CopilotPromptMigrationPlan {
    const sortedFiles = [...effectiveFiles].sort((left, right) =>
        left.relativePath.localeCompare(right.relativePath),
    );
    const destinations = new Map<string, PromptSkillDestination>();
    for (const file of sortedFiles) {
        if (fs.existsSync(file.sourcePath) && fs.statSync(file.sourcePath).isFile()) {
            destinations.set(
                file.relativePath.replace(/\\/g, '/').replace(/^\.github\//, ''),
                toDestination(file),
            );
        }
    }

    const proposals: CopilotPromptMigrationProposal[] = [];
    for (const file of sortedFiles) {
        const stem = promptStem(file.relativePath);
        if (!stem || !fs.existsSync(file.sourcePath) || !fs.statSync(file.sourcePath).isFile()) {
            continue;
        }

        const sourceFile = fs.readFileSync(file.sourcePath, 'utf-8');
        const authoredName = parseFrontmatter(sourceFile)?.fields.name?.trim();
        const targetSkillName = Object.hasOwn(BUILT_IN_PROMPT_SKILL_TARGETS, stem)
            ? BUILT_IN_PROMPT_SKILL_TARGETS[stem]
            : normalizeSkillName(authoredName || path.posix.basename(stem));
        const proposedSkillPath = `skills/${targetSkillName}/SKILL.md`;
        proposals.push({
            sourcePath: file.relativePath.replace(/\\/g, '/'),
            sourceFile: file.sourcePath,
            sourceLayer: file.sourceLayer,
            ...(file.sourceRepo ? { sourceRepo: file.sourceRepo } : {}),
            targetSkillName,
            proposedSkillPath,
            existingDestination: destinations.get(proposedSkillPath) ?? null,
            frontmatter: discloseFrontmatter(sourceFile),
        });
    }

    const proposalsBySkill = new Map<string, string[]>();
    for (const proposal of proposals) {
        const sourcePaths = proposalsBySkill.get(proposal.targetSkillName) ?? [];
        sourcePaths.push(proposal.sourcePath);
        proposalsBySkill.set(proposal.targetSkillName, sourcePaths);
    }
    const duplicateProposals = Array.from(proposalsBySkill.entries())
        .filter(([, sourcePaths]) => sourcePaths.length > 1)
        .map(([targetSkillName, sourcePaths]) => ({
            targetSkillName,
            sourcePaths: uniqueSorted(sourcePaths),
        }))
        .sort((left, right) => left.targetSkillName.localeCompare(right.targetSkillName));

    return {
        readOnly: true,
        workspaceRoot: path.resolve(workspaceRoot),
        ...(activeProfile ? { activeProfile } : {}),
        proposals,
        duplicateProposals,
    };
}

function formatOptional(value: string | null): string {
    return value ?? 'none';
}

export function formatCopilotPromptMigrationPlan(plan: CopilotPromptMigrationPlan): string[] {
    const lines = [
        'Copilot prompt migration plan (read-only):',
        `Workspace: ${plan.workspaceRoot}`,
        `Active profile: ${plan.activeProfile ?? 'none'}`,
        `Active prompt workflows: ${plan.proposals.length}`,
    ];

    for (const proposal of plan.proposals) {
        lines.push(`- ${proposal.sourcePath} -> /${proposal.targetSkillName}`);
        lines.push(`  proposed skill: ${proposal.proposedSkillPath}`);
        lines.push(
            `  existing destination: ${proposal.existingDestination?.relativePath ?? 'none'}`,
        );
        lines.push(
            `  frontmatter: agent=${formatOptional(proposal.frontmatter.agent)}, model=${formatOptional(proposal.frontmatter.model)}, tools=${formatOptional(proposal.frontmatter.tools)}, argument-hint=${formatOptional(proposal.frontmatter.argumentHint)}`,
        );
        lines.push(
            `  input variables: ${proposal.frontmatter.inputVariables.join(', ') || 'none'}`,
        );
        lines.push(
            `  relative references: ${proposal.frontmatter.relativeReferences.join(', ') || 'none'}`,
        );
    }

    if (plan.duplicateProposals.length > 0) {
        lines.push('Duplicate skill proposals:');
        for (const duplicate of plan.duplicateProposals) {
            lines.push(`- /${duplicate.targetSkillName}: ${duplicate.sourcePaths.join(', ')}`);
        }
    }
    lines.push(
        'No source or destination files were changed. Review semantic loss before creating a skill.',
    );
    return lines;
}

/** Register `metaflow plan-copilot-prompts`, which never writes source or destination files. */
export function registerPlanCopilotPromptsCommand(program: Command): void {
    program
        .command('plan-copilot-prompts')
        .description('Plan a read-only migration of active Copilot prompt files to skills')
        .option('--json', 'Output as JSON')
        .action((options: { json?: boolean }) => {
            try {
                const workspaceRoot = getWorkspaceRoot(program);
                const loaded = loadConfigOrExit(workspaceRoot);
                if (!loaded) {
                    return;
                }
                const resolved = resolveWorkspaceArtifacts(loaded.config, workspaceRoot);
                const plan = planCopilotPromptMigration(
                    workspaceRoot,
                    loaded.config.activeProfile,
                    resolved.effectiveFiles,
                );
                if (options.json) {
                    console.log(JSON.stringify(plan, null, 2));
                    return;
                }
                for (const line of formatCopilotPromptMigrationPlan(plan)) {
                    console.log(line);
                }
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                if (options.json) {
                    console.log(JSON.stringify({ error: message }, null, 2));
                } else {
                    console.error(`Error: ${message}`);
                }
                process.exitCode = 1;
            }
        });
}
