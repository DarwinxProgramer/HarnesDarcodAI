import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { ToolDefinition } from '../core/types.js';

export type SecurityViolationCode =
  | 'path_escape'
  | 'symlink_escape'
  | 'invalid_path'
  | 'approval_denied';

export class SecurityViolationError extends Error {
  public readonly code: SecurityViolationCode;

  constructor(code: SecurityViolationCode, message: string) {
    super(message);
    this.name = 'SecurityViolationError';
    this.code = code;
  }
}

export const SENSITIVE_TOOL_NAMES = new Set<string>(['write_file', 'run_command']);

function isOutsideRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel.startsWith('..') || path.isAbsolute(rel);
}

export function resolveSafePath(userPath: string, workspaceRoot: string): string {
  if (typeof userPath !== 'string' || userPath.trim().length === 0 || userPath.includes('\0')) {
    throw new SecurityViolationError(
      'invalid_path',
      'Invalid path: path must be a non-empty string without null bytes.',
    );
  }

  const realRoot = realpathSync(path.resolve(workspaceRoot));
  const candidate = path.resolve(realRoot, userPath);

  if (isOutsideRoot(realRoot, candidate)) {
    throw new SecurityViolationError(
      'path_escape',
      `Security violation: path "${userPath}" escapes the workspace root.`,
    );
  }

  const uncreatedSegments: string[] = [];
  let current = candidate;

  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      throw new SecurityViolationError(
        'path_escape',
        `Security violation: path "${userPath}" cannot be resolved inside the workspace root.`,
      );
    }
    uncreatedSegments.unshift(path.basename(current));
    current = parent;
  }

  const realAncestor = realpathSync(current);
  if (isOutsideRoot(realRoot, realAncestor)) {
    throw new SecurityViolationError(
      'symlink_escape',
      `Security violation: path "${userPath}" resolves through a symlink outside the workspace root.`,
    );
  }

  return uncreatedSegments.length > 0
    ? path.join(realAncestor, ...uncreatedSegments)
    : realAncestor;
}

export const assertInsideWorkspace = resolveSafePath;

export function isSensitiveTool(tool: Pick<ToolDefinition, 'name' | 'requiresApproval'>): boolean {
  return tool.requiresApproval || SENSITIVE_TOOL_NAMES.has(tool.name);
}

export function formatApprovalPrompt(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'write_file') {
    const target = typeof args['path'] === 'string' ? args['path'] : 'unknown';
    const content = typeof args['content'] === 'string' ? args['content'] : '';
    return `write_file: "${target}" (${Buffer.byteLength(content, 'utf8')} bytes)`;
  }

  if (toolName === 'run_command') {
    const command = typeof args['command'] === 'string' ? args['command'] : '';
    const cwd = typeof args['cwd'] === 'string' ? ` (cwd: "${args['cwd']}")` : '';
    return `run_command: "${command}"${cwd}`;
  }

  return `${toolName}: ${JSON.stringify(args)}`;
}
