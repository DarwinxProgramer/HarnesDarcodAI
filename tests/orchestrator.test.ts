import { it, expect, vi } from 'vitest';
import { Orchestrator } from '../src/agents/orchestrator.js';
import { MockProvider } from '../src/models/index.js';
import type { ToolRegistryContract } from '../src/core/types.js';
import { call, context, fixture } from './fixtures.js';
const delegate = (agentId = 'coder') => call('delegate_to_agent', { agentId, task: 'subtask' });

it('isolates histories, consolidates and links runs', async () => {
  const ctx = context();
  const log = vi.spyOn(ctx.logger, 'log');
  const mock = new MockProvider({
    steps: [delegate(), { content: 'child' }, (m) => ({ content: 'final ' + m.at(-1)?.content })],
  });
  expect(await new Orchestrator(ctx, { provider: () => mock }).turn('private')).toBe('final child');
  expect(JSON.stringify(mock.recordedCalls[1])).not.toContain('private');
  expect(log).toHaveBeenCalledWith(
    'run_end',
    expect.objectContaining({ agent: 'coder', parent: expect.any(String) }),
  );
  expect(JSON.stringify(log.mock.calls)).not.toContain('private');
});
it.each([
  ['orchestrator', {}, 'Ciclo'],
  ['missing', {}, 'desconocido'],
  ['coder', { maxDepth: 0 }, 'Profundidad'],
  ['coder', { maxDelegations: 0 }, 'agotadas'],
] as const)('rejects delegation %#', async (target, opts, error) => {
  const mock = new MockProvider({
    steps: [delegate(target), (m) => ({ content: m.at(-1)!.content })],
  });
  expect(await new Orchestrator(context(), { ...opts, provider: () => mock }).turn('x')).toContain(
    error,
  );
});
it('contains child errors and redacts provider detail', async () => {
  const mock = new MockProvider({
    steps: [delegate(), new Error('private'), (m) => ({ content: m.at(-1)!.content })],
  });
  const result = await new Orchestrator(context(), { provider: () => mock }).turn('x');
  expect(result).toContain('Fallo del proveedor');
  expect(result).not.toContain('private');
});
it('caps total generations across nested loops', async () => {
  const mock = new MockProvider({
    steps: [delegate(), ...Array(12).fill(call('load_skill', { skillName: 'debugging' }))],
  });
  expect(await new Orchestrator(context(), { provider: () => mock }).turn('x')).toContain(
    'Presupuesto',
  );
  expect(mock.recordedCalls).toHaveLength(10);
});
it('rejects oversized protected context before inference', async () => {
  const mock = new MockProvider();
  expect(
    await new Orchestrator(context(), { provider: () => mock, maxTokens: 10 }).turn('x'),
  ).toContain('excesivo');
  expect(mock.recordedCalls).toHaveLength(0);
});
it('preserves approval callback in the child and propagates denial', async () => {
  const { root, put } = fixture();
  const ctx = context(root);
  const base = new Orchestrator(context());
  for (const id of ['orchestrator', 'coder']) {
    const profile = base.agents.get(id);
    profile.defaultSkills = [];
    if (id === 'coder') profile.allowedTools.push('write_file');
    put('agents/' + id + '.json', JSON.stringify(profile));
  }
  const registry: ToolRegistryContract = {
    register: vi.fn(),
    getToolDefinitions: () => [],
    get: (name) => ({
      name,
      description: 'test',
      parametersSchema: {},
      requiresApproval: true,
      execute: vi.fn(),
    }),
    async execute(name, args, child) {
      return (await child.requestApproval(name)) ? 'approved' : 'denied';
    },
  };
  const echo = (m: import('../src/core/types.js').Message[]) => ({ content: m.at(-1)!.content });
  const mock = new MockProvider({ steps: [delegate(), call('write_file', {}), echo, echo] });
  expect(await new Orchestrator(ctx, { registry, provider: () => mock }).turn('x')).toBe('denied');
  expect(ctx.requestApproval).toHaveBeenCalledWith('write_file');
});
