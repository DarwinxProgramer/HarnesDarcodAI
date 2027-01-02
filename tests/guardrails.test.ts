import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertInsideWorkspace,
  formatApprovalPrompt,
  isSensitiveTool,
  resolveSafePath,
  SecurityViolationError,
} from '../src/tools/guardrails.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'darcodai-guardrails-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveSafePath / assertInsideWorkspace', () => {
  it('resolves valid existing and non-existing paths inside the workspace', () => {
    const root = makeTempDir();
    const realRoot = realpathSync(root);
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'app.ts'), 'export const ok = true;\n', 'utf8');

    expect(resolveSafePath('.', root)).toBe(realRoot);
    expect(resolveSafePath('src/app.ts', root)).toBe(path.join(realRoot, 'src', 'app.ts'));
    expect(assertInsideWorkspace('src/nested/new-file.ts', root)).toBe(
      path.join(realRoot, 'src', 'nested', 'new-file.ts'),
    );
  });

  it('blocks relative path traversal attempts', () => {
    const root = makeTempDir();
    const escapes = ['..', '../outside.txt', '../../etc/passwd', 'src/../../outside.txt'];

    for (const target of escapes) {
      expect(() => resolveSafePath(target, root)).toThrow(SecurityViolationError);
      expect(() => resolveSafePath(target, root)).toThrow(/escapes the workspace root/);
    }
  });

  it('blocks absolute paths outside the workspace root', () => {
    const root = makeTempDir();
    const outsideTargets = ['/etc/passwd', 'C:\\Windows\\System32\\cmd.exe', 'Z:\\secret.txt'];

    for (const target of outsideTargets) {
      try {
        resolveSafePath(target, root);
        expect.unreachable(`Expected path "${target}" to be rejected`);
      } catch (error) {
        expect(error).toBeInstanceOf(SecurityViolationError);
        expect((error as SecurityViolationError).code).toBe('path_escape');
      }
    }
  });

  it('rejects empty, whitespace, and null-byte paths', () => {
    const root = makeTempDir();

    for (const bad of ['', '   ', 'src/file\0.ts']) {
      try {
        resolveSafePath(bad, root);
        expect.unreachable(`Expected invalid path to be rejected`);
      } catch (error) {
        expect(error).toBeInstanceOf(SecurityViolationError);
        expect((error as SecurityViolationError).code).toBe('invalid_path');
      }
    }
  });

  it('blocks symlinks/junctions pointing outside the workspace', () => {
    const root = makeTempDir('darcodai-ws-');
    const outside = makeTempDir('darcodai-outside-');
    writeFileSync(path.join(outside, 'secret.txt'), 'top-secret', 'utf8');

    const linkPath = path.join(root, 'escape-link');
    try {
      symlinkSync(outside, linkPath, 'junction');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        return;
      }
      throw error;
    }

    try {
      resolveSafePath('escape-link/secret.txt', root);
      expect.unreachable('Expected symlink escape to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(SecurityViolationError);
      expect((error as SecurityViolationError).code).toBe('symlink_escape');
    }

    try {
      resolveSafePath('escape-link/new-subdir/payload.txt', root);
      expect.unreachable('Expected symlink escape with uncreated segments to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(SecurityViolationError);
      expect((error as SecurityViolationError).code).toBe('symlink_escape');
    }
  });
});

describe('sensitivity helpers', () => {
  it('identifies sensitive tools and formats readable approval prompts', () => {
    expect(isSensitiveTool({ name: 'read_file', requiresApproval: false })).toBe(false);
    expect(isSensitiveTool({ name: 'write_file', requiresApproval: false })).toBe(true);
    expect(isSensitiveTool({ name: 'run_command', requiresApproval: true })).toBe(true);
    expect(isSensitiveTool({ name: 'custom_delete', requiresApproval: true })).toBe(true);

    expect(formatApprovalPrompt('write_file', { path: 'src/a.ts', content: 'hello' })).toBe(
      'write_file: "src/a.ts" (5 bytes)',
    );
    expect(formatApprovalPrompt('run_command', { command: 'npm test', cwd: 'src' })).toBe(
      'run_command: "npm test" (cwd: "src")',
    );
  });
});
