import { expect, it, vi } from 'vitest';
import { session } from '../src/cli/commands.js';
import { demonstration, evaluate } from '../src/cli/demo.js';
import { MockProvider, ModelProviderError } from '../src/models/index.js';
import { call, context, delegate, workspace } from './fixtures.js';
import type { ModelResponse } from '../src/core/types.js';

const load = () => call('load_skill', { skillName: 'debugging' });

const guide = '---\nname: nueva\ndescription: ensayo\ntags: [qa]\n---\nDatos';

it('shows public diagnostics without prompt, API values or inferred usage', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'private-placeholder');
  try {
    const app = session(context());
    expect(await app.handle('/doctor')).toContain('openai configurado');
    expect(await app.handle('/doctor')).not.toContain('private-placeholder');
    expect(await app.handle('/inspect skill debugging')).toContain('bytesCuerpo');
    expect(await app.handle('/inspect agent reviewer')).not.toContain('systemPrompt');
    expect(await app.handle('/inspect unknown x')).toContain('inválidos');
    expect(await app.handle('/permissions')).toContain('delegate_to_agent');
    await app.handle('private-placeholder');
    expect(await app.handle('/trace')).not.toContain('private-placeholder');
    expect(await app.handle('/session')).toContain('estimados');
    expect(app.snapshot()).toMatchObject({ turnos: 1, solicitudes: 1, proveedorTokens: {} });
  } finally {
    vi.unstubAllEnvs();
  }
});

it('cancels future calls and discards a late tool request', async () => {
  let finish!: (r: ModelResponse) => void;
  const response = new Promise<ModelResponse>((resolve) => {
    finish = resolve;
  });
  const mock = new MockProvider({ steps: [() => response] });
  const app = session(context(), { provider: () => mock });
  const running = app.handle('late');
  expect(await app.handle('/agent coder')).toContain('Turno activo');
  expect(await app.handle('/cancel')).toContain('local');
  finish(delegate('coder', 'aislada'));
  expect(await running).toContain('cancelado');
  expect(await app.handle('/history')).toContain('vacío');
  expect(app.snapshot()).toMatchObject({ herramientas: 0, delegaciones: 0 });
  expect(await app.handle('/cancel')).toContain('Sin turno');
});

it('retains previously accepted history when oversized output or input is rejected', async () => {
  const mock = new MockProvider({ steps: [{ content: 'ok' }, { content: 'x'.repeat(12000) }] });
  const app = session(context(), { provider: () => mock, maxTokens: 1200 });
  await app.handle('first');
  expect(await app.handle('x'.repeat(12000))).toContain('excesivo');
  expect(await app.handle('second')).toContain('sin guardar');
  expect(await app.handle('/history')).toBe('first');
  expect(mock.recordedCalls).toHaveLength(2);
});

it('stops before sending oversized tool observations', async () => {
  const { root, put } = workspace();
  put('skills/a.md', guide + 'x'.repeat(12000));
  const mock = new MockProvider({ steps: [call('load_skill', { skillName: 'nueva' })] });
  const app = session(context(root), { provider: () => mock, maxTokens: 1200 });
  expect(await app.handle('review')).toContain('excesivo');
  expect(mock.recordedCalls).toHaveLength(1);
  expect(await app.handle('/history')).toContain('vacío');
});

it('redacts provider details while keeping the category and counting attempts', async () => {
  const mock = new MockProvider({
    steps: [new ModelProviderError('mock', 'quota_exceeded', 'sensitive')],
  });
  const app = session(context(), { provider: () => mock });
  const result = await app.handle('x');
  expect(result).toContain('quota_exceeded');
  expect(result).not.toContain('sensitive');
  expect(app.snapshot()).toMatchObject({ errores: 1, solicitudes: 1 });
});

it('fails safely on factory error', async () => {
  const app = session(context(), {
    provider: () => {
      throw Error('sensitive');
    },
  });
  expect(await app.handle('x')).toContain('Error de sesión');
  expect(await app.handle('/trace')).not.toContain('sensitive');
});

it('fails the demonstration when the observed result diverges', async () => {
  const app = session(context(), { provider: demonstration() });
  const handle = app.handle;
  app.handle = async (line) => (line === '/doctor' ? 'bad' : handle(line));
  const print = vi.fn();
  await expect(evaluate(app, print)).rejects.toThrow(/fallida/);
  expect(print).toHaveBeenCalledWith(expect.stringContaining('1 fallidos'));
});

it('preserves committed turns only and records the failure', async () => {
  const mock = new MockProvider({
    steps: [
      { content: 'ok' },
      new Error('failed'),
      { content: 'Model provider error (mock): example' },
    ],
  });
  const app = session(context(), { provider: () => mock });
  await app.handle('first');
  await app.handle('failed');
  expect(await app.handle('/history')).toBe('first');
  expect(await app.handle('/trace')).toContain('error');
  await app.handle('next');
  expect(mock.recordedCalls[2]!.messages.slice(1).map((m) => m.content)).toEqual([
    'first',
    'ok',
    'next',
  ]);
  expect(await app.handle('/history')).toBe('first\nnext');
});

it.each([
  [Array.from({ length: 10 }, load), 'Safety limit'],
  [[delegate(), ...Array.from({ length: 9 }, load)], 'Presupuesto'],
  [[delegate(), { content: 'done' }, new Error('after')], 'Fallo del proveedor'],
  [[call('load_skill', { skillName: 'unknown' }), new Error('after')], 'Fallo del proveedor'],
] as const)('discards unsuccessful loops %#', async (steps, reason) => {
  const mock = new MockProvider({ steps: [...steps, { content: 'ok' }] });
  const app = session(context(), { provider: () => mock });
  expect(await app.handle('discard')).toContain(reason);
  expect(await app.handle('/trace')).toContain('history_discarded');
  expect(await app.handle('/history')).toContain('vacío');
  await app.handle('next');
  expect(mock.recordedCalls.at(-1)!.messages.map((m) => m.role)).toEqual(['system', 'user']);
});

it('commits recovered tool errors only after completion', async () => {
  const mock = new MockProvider({
    steps: [call('load_skill', { skillName: 'unknown' }), { content: 'resolved' }],
  });
  const app = session(context(), { provider: () => mock });
  expect(await app.handle('check')).toBe('resolved');
  expect(await app.handle('/history')).toBe('check');
  expect(await app.handle('/trace')).toContain('falló');
});
