import { describe, expect, it, vi } from 'vitest';
import { session } from '../src/cli/commands.js';
import { MockProvider } from '../src/models/index.js';
import { context, delegate, echo } from './fixtures.js';

describe('CLI free model selection', () => {
  it('lists curated NVIDIA and OpenRouter presets via /models without leaking keys', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-hidden-secret');
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-hidden-secret');
    try {
      const app = session(context());
      const output = (await app.handle('/models')) ?? '';

      expect(output).toContain('nemotron-super');
      expect(output).toContain('nemotron-ultra');
      expect(output).toContain('gemma-31b');
      expect(output).toContain('nvidia (configurado)');
      expect(output).toContain('openrouter (configurado)');
      expect(output).not.toContain('nvapi-hidden-secret');
      expect(output).not.toContain('sk-or-hidden-secret');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('selects a preset alias and passes its exact model id to the provider', async () => {
    const requested: string[] = [];
    const mock = new MockProvider({ steps: [echo] });
    const app = session(context(), {
      provider: (name) => {
        requested.push(name);
        return mock;
      },
    });

    const status = await app.handle('/model nemotron-super');
    expect(status).toContain('nvidia');
    expect(status).toContain('nvidia/nemotron-3.5-super-vl-120b-a12b');

    await app.handle('hello');
    expect(requested).toEqual(['nvidia']);
    expect(mock.recordedCalls[0]?.config?.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
  });

  it('supports arbitrary custom model slugs for OpenRouter', async () => {
    const requested: string[] = [];
    const mock = new MockProvider({ steps: [echo] });
    const app = session(context(), {
      provider: (name) => {
        requested.push(name);
        return mock;
      },
    });

    const status = await app.handle('/model openrouter google/gemma-4-31b-it:free');
    expect(status).toContain('openrouter');
    expect(status).toContain('google/gemma-4-31b-it:free');

    await app.handle('check');
    expect(requested).toEqual(['openrouter']);
    expect(mock.recordedCalls[0]?.config?.model).toBe('google/gemma-4-31b-it:free');
  });

  it('propagates --all model override across /agent switches and delegated sub-agents until /model default', async () => {
    const requested: string[] = [];
    const mock = new MockProvider({
      steps: [delegate('coder', 'inspect'), { content: 'child ok' }, echo, echo],
    });
    const app = session(context(), {
      provider: (name) => {
        requested.push(name);
        return mock;
      },
    });

    const selected = await app.handle('/model nemotron-ultra --all');
    expect(selected).toContain('sesión completa');
    expect(selected).toContain('nvidia/nemotron-3-ultra-550b-a55b:free');

    await app.handle('delegate task');
    expect(requested).toEqual(['openrouter', 'openrouter']);
    expect(mock.recordedCalls[0]?.config?.model).toBe('nvidia/nemotron-3-ultra-550b-a55b:free');
    expect(mock.recordedCalls[1]?.config?.model).toBe('nvidia/nemotron-3-ultra-550b-a55b:free');

    const switched = await app.handle('/agent coder');
    expect(switched).toContain('openrouter');
    expect(switched).toContain('nvidia/nemotron-3-ultra-550b-a55b:free');

    await app.handle('direct task');
    expect(requested).toEqual(['openrouter', 'openrouter', 'openrouter']);

    const reset = await app.handle('/model default');
    expect(reset).toContain('mock');
    expect(reset).not.toContain('sesión completa');
  });

  it('keeps child defaults and resets on /agent switch when --all is omitted', async () => {
    const requested: string[] = [];
    const mock = new MockProvider({
      steps: [delegate('coder', 'inspect'), { content: 'child mock ok' }, echo],
    });
    const app = session(context(), {
      provider: (name) => {
        requested.push(name);
        return mock;
      },
    });

    await app.handle('/model nvidia');
    await app.handle('go');
    expect(requested).toEqual(['nvidia', 'mock']);

    const afterSwitch = await app.handle('/agent architect');
    expect(afterSwitch).toContain('mock');
  });
});
