import type { Message } from '../src/core/types.js';
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import { NoopExecutionLogger } from '../src/core/index.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'darcod-'));
  roots.push(root);
  for (const dir of ['skills', 'agents']) mkdirSync(join(root, dir));
  const put = (name: string, data: string) => writeFileSync(join(root, name), data);
  return { root, put };
}
export const context = (workspaceRoot = process.cwd()) => ({
  workspaceRoot,
  activeAgent: 'orchestrator',
  logger: new NoopExecutionLogger(),
  requestApproval: vi.fn(async () => false),
});
export const call = (name: string, args: Record<string, unknown>) => ({
  content: '',
  toolCalls: [{ id: 'test', name, arguments: args }],
});

export function workspace() {
  const data = fixture();
  for (const d of ['skills', 'agents']) cpSync(d, join(data.root, d), { recursive: true });
  return data;
}

export const echo = (m: Message[]) => ({ content: m.at(-1)!.content });
export const delegate = (agentId = 'coder', task = 'child') =>
  call('delegate_to_agent', { agentId, task });
