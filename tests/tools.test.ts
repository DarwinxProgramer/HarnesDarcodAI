import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Orchestrator } from '../src/agents/orchestrator.js';
import { NoopExecutionLogger } from '../src/core/logger.js';
import type { ExecutionContext } from '../src/core/types.js';
import { MockProvider } from '../src/models/mock.provider.js';
import {
  createFilesystemTools,
  createReadFileTool,
  createWriteFileTool,
} from '../src/tools/filesystem.tools.js';
import { SecurityViolationError } from '../src/tools/guardrails.js';
import { createDefaultToolRegistry, ToolRegistry } from '../src/tools/registry.js';
import { createRunCommandTool } from '../src/tools/shell.tools.js';

const tempDirs: string[] = [];

function makeTempWorkspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'darcodai-tools-'));
  tempDirs.push(dir);
  return dir;
}

function makeContext(
  workspaceRoot: string,
  overrides: Partial<ExecutionContext> = {},
): ExecutionContext {
  return {
    workspaceRoot,
    activeAgent: 'coder',
    requestApproval: async () => true,
    logger: new NoopExecutionLogger(),
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('filesystem tools', () => {
  it('reads full files, slices line ranges, and rejects directories or traversal', async () => {
    const root = makeTempWorkspace();
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'src', 'sample.ts'), 'line1\nline2\nline3\nline4', 'utf8');

    const readFileTool = createReadFileTool();
    const ctx = makeContext(root);

    expect(await readFileTool.execute({ path: 'src/sample.ts' }, ctx)).toBe(
      'line1\nline2\nline3\nline4',
    );
    expect(
      await readFileTool.execute({ path: 'src/sample.ts', startLine: 2, endLine: 3 }, ctx),
    ).toBe('line2\nline3');
    await expect(readFileTool.execute({ path: 'src' }, ctx)).rejects.toThrow(/not a regular file/);
    await expect(readFileTool.execute({ path: '../../etc/passwd' }, ctx)).rejects.toBeInstanceOf(
      SecurityViolationError,
    );
  });

  it('writes atomically, creates nested directories, overwrites cleanly, and requires approval', async () => {
    const root = makeTempWorkspace();
    const writeFileTool = createWriteFileTool();
    const ctx = makeContext(root);

    expect(writeFileTool.requiresApproval).toBe(true);

    const firstMsg = await writeFileTool.execute(
      { path: 'nested/dir/hello.txt', content: 'first version' },
      ctx,
    );
    expect(firstMsg).toContain('13 bytes');
    expect(readFileSync(path.join(root, 'nested', 'dir', 'hello.txt'), 'utf8')).toBe(
      'first version',
    );

    await writeFileTool.execute({ path: 'nested/dir/hello.txt', content: 'updated' }, ctx);
    expect(readFileSync(path.join(root, 'nested', 'dir', 'hello.txt'), 'utf8')).toBe('updated');
    expect(readdirSync(path.join(root, 'nested', 'dir'))).toEqual(['hello.txt']);

    await expect(
      writeFileTool.execute({ path: '../escape.txt', content: 'nope' }, ctx),
    ).rejects.toBeInstanceOf(SecurityViolationError);
  });

  it('lists directories and searches files while skipping node_modules and .git', async () => {
    const root = makeTempWorkspace();
    mkdirSync(path.join(root, 'src'), { recursive: true });
    mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(path.join(root, '.git'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'index.ts'), 'export const Needle = 42;\n', 'utf8');
    writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'const needle = 1;\n', 'utf8');
    writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: needle\n', 'utf8');

    const registry = new ToolRegistry().registerMany(createFilesystemTools());
    const ctx = makeContext(root);

    const listing = await registry.execute('list_directory', { recursive: true }, ctx);
    expect(listing).toContain('[file] src/index.ts');
    expect(listing).not.toContain('node_modules/pkg');
    expect(listing).not.toContain('.git/HEAD');

    const insensitive = await registry.execute('search_files', { query: 'needle' }, ctx);
    expect(insensitive).toBe('src/index.ts:1: export const Needle = 42;');

    const sensitive = await registry.execute(
      'search_files',
      { query: 'needle', caseSensitive: true },
      ctx,
    );
    expect(sensitive).toBe('No matches found for "needle".');
  });
});

describe('run_command tool', () => {
  it('runs a portable command inside the workspace and captures output and exit codes', async () => {
    const root = makeTempWorkspace();
    const runCommand = createRunCommandTool();
    const ctx = makeContext(root);

    expect(runCommand.requiresApproval).toBe(true);

    const ok = await runCommand.execute(
      { command: 'node -e "console.log(\'darcodai-shell-ok\')"' },
      ctx,
    );
    expect(ok).toContain('Exit code: 0');
    expect(ok).toContain('darcodai-shell-ok');

    const failed = await runCommand.execute(
      { command: 'node -e "console.error(\'boom\'); process.exit(3)"' },
      ctx,
    );
    expect(failed).toContain('Exit code: 3');
    expect(failed).toContain('STDERR:');
    expect(failed).toContain('boom');
  });

  it('kills commands exceeding timeout and rejects cwd outside the workspace', async () => {
    const root = makeTempWorkspace();
    const runCommand = createRunCommandTool({ timeoutMs: 250 });
    const ctx = makeContext(root);

    const timedOut = await runCommand.execute(
      { command: 'node -e "setTimeout(() => {}, 5000)"', timeoutMs: 250 },
      ctx,
    );
    expect(timedOut).toContain('timed out after 250 ms');

    await expect(
      runCommand.execute({ command: 'node -e "console.log(1)"', cwd: '../..' }, ctx),
    ).rejects.toBeInstanceOf(SecurityViolationError);
  });
});

describe('ToolRegistry', () => {
  it('validates Zod schemas before asking approval, enforces HITL, and blocks unsafe registration', async () => {
    const root = makeTempWorkspace();
    const registry = createDefaultToolRegistry();
    const requestApproval = vi.fn(async () => false);
    const ctx = makeContext(root, { requestApproval });

    // Invalid schema fails BEFORE requesting approval.
    await expect(registry.execute('write_file', { path: '' }, ctx)).rejects.toThrow(
      /Invalid arguments/,
    );
    expect(requestApproval).not.toHaveBeenCalled();

    // Denied approval throws SecurityViolationError('approval_denied') and does not write.
    await expect(
      registry.execute('write_file', { path: 'blocked.txt', content: 'data' }, ctx),
    ).rejects.toMatchObject({
      name: 'SecurityViolationError',
      code: 'approval_denied',
    });
    expect(requestApproval).toHaveBeenCalledTimes(1);

    // Read-only tool skips HITL.
    writeFileSync(path.join(root, 'ok.txt'), 'hello', 'utf8');
    expect(await registry.execute('read_file', { path: 'ok.txt' }, ctx)).toBe('hello');
    expect(requestApproval).toHaveBeenCalledTimes(1);

    // Rejects registering sensitive tool without requiresApproval: true.
    expect(() =>
      new ToolRegistry().register({
        name: 'write_file',
        description: 'unsafe',
        parametersSchema: {},
        requiresApproval: false,
        execute: async () => '',
      }),
    ).toThrow(/requiresApproval: true/);
  });

  it('integrates with Orchestrator enforcing per-role tool permissions and HITL', async () => {
    const root = process.cwd();
    const registry = createDefaultToolRegistry();
    const requestApproval = vi.fn(async () => false);

    const mock = new MockProvider({
      steps: [
        {
          content: '',
          toolCalls: [{ id: 'w1', name: 'write_file', arguments: { path: 'nope.txt', content: 'x' } }],
        },
        { content: 'Approval denied acknowledged.' },
      ],
    });

    const orchestrator = new Orchestrator(
      makeContext(root, { activeAgent: 'coder', requestApproval }),
      { registry, provider: () => mock },
    );

    expect(orchestrator.permissions('architect').disponibles.sort()).toEqual([
      'list_directory',
      'load_skill',
      'read_file',
      'search_files',
    ]);
    expect(orchestrator.permissions('coder').disponibles.sort()).toEqual([
      'list_directory',
      'load_skill',
      'read_file',
      'run_command',
      'search_files',
      'write_file',
    ]);

    const result = await orchestrator.runTurn('Try writing a file');
    expect(result.stopReason).toBe('completed');
    expect(requestApproval).toHaveBeenCalledTimes(1);
    const toolObservation = mock.recordedCalls[1]!.messages.find((m) => m.toolCallId === 'w1');
    expect(toolObservation?.content).toContain('User denied execution');
  });
});
