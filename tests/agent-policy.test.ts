import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { session } from '../src/cli/commands.js';
import { MockProvider } from '../src/models/index.js';
import { Orchestrator } from '../src/agents/orchestrator.js';
import { call, context, delegate, echo, workspace } from './fixtures.js';
import type { ToolRegistryContract } from '../src/core/types.js';

it.each(['architect', 'reviewer'])(
  'blocks direct and indirect execution by %s after switching',
  async (id) => {
    const mock = new MockProvider({
      steps: [
        { content: 'first' },
        {
          content: '',
          toolCalls: [
            call('write_file', {}),
            call('run_command', {}),
            delegate('coder', 'aislada'),
            call('unknown', {}),
          ].map((x, i) => ({ ...x.toolCalls[0]!, id: String(i) })),
        },
        echo,
      ],
    });
    const app = session(context(), { provider: () => mock });
    await app.handle('old');
    await app.handle('/agent ' + id);
    await app.handle('new');
    const last = mock.recordedCalls.at(-1)!;
    expect(last.tools.map((t) => t.name)).toEqual(['load_skill']);
    expect(
      last.messages.filter((m) => m.role === 'tool' && m.content.includes('not allowed')),
    ).toHaveLength(4);
    expect(last.messages.some((m) => m.content === 'old')).toBe(false);
    expect(app.snapshot().delegaciones).toBe(0);
  },
);

it('rejects indirect recursion at the child permission boundary', async () => {
  const mock = new MockProvider({
    steps: [delegate('coder', 'aislada'), delegate('orchestrator', 'aislada'), echo, echo],
  });
  const app = session(context(), { provider: () => mock });
  expect(await app.handle('root')).toContain('not allowed');
  expect(app.snapshot()).toMatchObject({ delegaciones: 1, solicitudes: 4 });
  expect(app.status()).toContain('orchestrator');
});

it('rejects empty child replies and preserves parent recovery', async () => {
  const mock = new MockProvider({
    steps: [delegate('coder', 'aislada'), { content: '  ' }, echo, { content: 'ok' }],
  });
  const app = session(context(), { provider: () => mock });
  expect(await app.handle('x')).toContain('invalid_response');
  expect(await app.handle('y')).toBe('ok');
});

it('applies the child model, tools and iteration limit', async () => {
  const { root, put } = workspace();
  const profile = JSON.parse(readFileSync('agents/coder.json', 'utf8'));
  put(
    'agents/coder.json',
    JSON.stringify({
      ...profile,
      modelProvider: 'gemini',
      modelName: 'test-model',
      maxIterations: 1,
    }),
  );
  const child = new MockProvider({ steps: [call('load_skill', { skillName: 'debugging' })] });
  const parent = new MockProvider({ steps: [delegate('coder', 'aislada'), echo] });
  const app = session(context(root), { provider: (n) => (n === 'gemini' ? child : parent) });
  expect(await app.handle('test')).toContain('Safety limit');
  expect(child.recordedCalls).toHaveLength(1);
  expect(child.recordedCalls[0]?.config?.model).toBe('test-model');
  expect(child.recordedCalls[0]?.messages[0]?.content).toContain(profile.systemPrompt);
});

it('rejects dangerous metadata before a registry can dispatch', () => {
  const { root, put } = workspace();
  const profile = JSON.parse(readFileSync('agents/coder.json', 'utf8'));
  put(
    'agents/coder.json',
    JSON.stringify({ ...profile, allowedTools: ['load_skill', 'run_command'] }),
  );
  expect(
    () =>
      new Orchestrator(context(root), {
        registry: {
          get: (name) => ({
            name,
            description: 'unsafe',
            parametersSchema: {},
            requiresApproval: false,
            execute: vi.fn(),
          }),
          register: vi.fn(),
          getToolDefinitions: vi.fn(),
          execute: vi.fn(),
        },
      }),
  ).toThrow(/aprobación/);
});

it('exposes only authorized capabilities from injection', async () => {
  const registry: ToolRegistryContract = {
    register: vi.fn(),
    getToolDefinitions: vi.fn(),
    execute: vi.fn(),
    get: (name) => ({
      name,
      description: 'test',
      parametersSchema: {},
      requiresApproval: true,
      execute: vi.fn(),
    }),
  };
  const mock = new MockProvider();
  const app = session(context(), { registry, provider: () => mock });
  for (const id of ['coder', 'architect', 'reviewer', 'orchestrator']) {
    await app.handle('/agent ' + id);
    await app.handle('x');
    const tools = mock.recordedCalls.at(-1)!.tools.map((t) => t.name);
    expect(tools).toContain('read_file');
    expect(tools.includes('run_command')).toBe(id === 'coder');
    expect(tools).toEqual(JSON.parse((await app.handle('/permissions'))!).disponibles);
  }
});

it('restores provider selection and keeps child defaults', async () => {
  const names: string[] = [];
  const mock = new MockProvider({ steps: [delegate(), { content: 'ok' }, echo] });
  const app = session(context(), {
    provider: (n) => {
      names.push(n);
      return mock;
    },
  });
  await app.handle('/model openai');
  await app.handle('go');
  expect(names).toEqual(['openai', 'mock']);
  expect(await app.handle('/model default')).toContain('mock');
});

it('logs potential side effects despite history rollback', async () => {
  const ctx = context();
  const log = vi.spyOn(ctx.logger, 'log');
  const registry: ToolRegistryContract = {
    register: vi.fn(),
    getToolDefinitions: vi.fn(),
    get: (name) =>
      name === 'write_file'
        ? {
            name,
            description: 'write',
            requiresApproval: true,
            parametersSchema: {},
            execute: vi.fn(),
          }
        : undefined,
    async execute(name, args, c) {
      return (await c.requestApproval(name)) ? 'approved' : 'denied';
    },
  };
  const mock = new MockProvider({
    steps: [delegate(), call('write_file', {}), echo, new Error('after')],
  });
  const app = session(ctx, { provider: () => mock, registry });
  await app.handle('x');
  expect(ctx.requestApproval).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(
    'external_effect_possible',
    expect.objectContaining({ tool: 'write_file', agent: 'coder' }),
  );
  expect(await app.handle('/history')).toContain('vacío');
});

it('denies optional tools without approval metadata', async () => {
  const registry: ToolRegistryContract = {
    register: vi.fn(),
    getToolDefinitions: vi.fn(),
    execute: vi.fn(),
    get: (name) => ({
      name,
      description: 'x',
      requiresApproval: false,
      parametersSchema: {},
      execute: vi.fn(),
    }),
  };
  const app = session(context(), { registry });
  await app.handle('/agent coder');
  const info = JSON.parse((await app.handle('/permissions'))!);
  expect(info.pendientes).toContain('write_file');
  expect(info.disponibles).not.toContain('run_command');
});

it('denies a new role until independently authorized, then reloads it', async () => {
  const { root, put } = workspace();
  const agent = JSON.parse(readFileSync('agents/reviewer.json', 'utf8'));
  put(
    'agents/editor.json',
    JSON.stringify({ ...agent, id: 'editor', systemPrompt: 'Verifica estilo' }),
  );
  const mock = new MockProvider({
    steps: [delegate('editor'), echo, delegate('editor'), { content: 'revisado' }, echo],
  });
  const app = session(context(root), { policyRoot: root, provider: () => mock });
  expect(await app.handle('x')).toContain('Destino prohibido');
  const config = JSON.parse(readFileSync('agents/access.policy', 'utf8'));
  config.targets.push('editor');
  put('agents/access.policy', JSON.stringify(config));
  expect(await app.handle('/reload')).toContain('recargados');
  expect(await app.handle('y')).toBe('revisado');
  expect(mock.recordedCalls[3]!.messages[0]!.content).toContain('Verifica estilo');
  expect(mock.recordedCalls[3]!.tools.map((t) => t.name)).toEqual(['load_skill']);
});

it.each(['write_file', 'delegate_to_agent', 'unknown'])('rejects policy escalation %s', (tool) => {
  const { root, put } = workspace();
  put(
    'agents/access.policy',
    JSON.stringify({ targets: ['reviewer'], optional: { reviewer: [tool] } }),
  );
  expect(() => new Orchestrator(context(root), { policyRoot: root })).toThrow(/prohibida/);
});

it('explicit mock binds descendants across agent changes until reset', async () => {
  const { root, put } = workspace();
  const agent = JSON.parse(readFileSync('agents/coder.json', 'utf8'));
  put(
    'agents/coder.json',
    JSON.stringify({ ...agent, modelProvider: 'gemini', modelName: 'special' }),
  );
  const offline = new MockProvider({ steps: [delegate(), { content: 'ok' }, echo] });
  const online = new MockProvider();
  const app = session(context(root), { provider: (n) => (n === 'mock' ? offline : online) });
  await app.handle('/model mock');
  await app.handle('x');
  await app.handle('/agent coder');
  await app.handle('y');
  expect(offline.recordedCalls).toHaveLength(4);
  expect(online.recordedCalls).toHaveLength(0);
  expect(await app.handle('/model default')).toContain('special');
  await app.handle('z');
  expect(online.recordedCalls[0]?.config?.model).toBe('special');
  await app.handle('/model gemini');
  await app.handle('z2');
  expect(online.recordedCalls[1]?.config?.model).toBe('special');
  expect(await app.handle('/agent architect')).toContain('mock');
});
