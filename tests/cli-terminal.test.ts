import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { session } from '../src/cli/commands.js';
import { MockProvider } from '../src/models/index.js';
import { call, context, echo, workspace } from './fixtures.js';
import type { ToolRegistryContract } from '../src/core/types.js';
import { PassThrough } from 'node:stream';
import { main } from '../src/cli/index.js';
import { commandTone, terminal } from '../src/cli/render.js';

it.each(['/cancel\n', '\x03'])(
  'interrupts an in-flight turn through terminal input %#',
  async (interrupt) => {
    const { root } = workspace();
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 32 });
    let transcript = '';
    output.on('data', (d) => {
      transcript += d.toString();
    });
    const mock = new MockProvider({
      steps: [
        () => {
          input.write(interrupt);
          return { content: 'late-result' };
        },
      ],
    });
    const done = main(false, root, input, output, { provider: () => mock });
    input.write('task\n');
    input.write('/exit\n');
    await done;
    expect(transcript).toContain('cancelado localmente');
    expect(transcript).not.toContain('late-result');
    expect(input.isPaused()).toBe(true);
    expect(input.listenerCount('keypress')).toBe(0);
    // Node retira su decodificador de teclado al recibir el siguiente bloque.
    input.resume();
    input.end(' ');
    await new Promise<void>((resolve) => input.once('end', resolve));
    expect(input.listenerCount('data')).toBe(0);
  },
);

it('closes an idle terminal on Ctrl+C', async () => {
  const { root } = workspace();
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const done = main(false, root, input, new PassThrough());
  input.write('\x03');
  await done;
  expect(input.isPaused()).toBe(true);
  expect(input.listenerCount('keypress')).toBe(0);
  // Node retira su decodificador de teclado al recibir el siguiente bloque.
  input.resume();
  input.end(' ');
  await new Promise<void>((resolve) => input.once('end', resolve));
  expect(input.listenerCount('data')).toBe(0);
});

it.each(['n\n', '\x03'])(
  'denies an interactive approval %# and releases the question',
  async (answer) => {
    const { root, put } = workspace();
    const profile = JSON.parse(readFileSync('agents/coder.json', 'utf8'));
    put(
      'agents/coder.json',
      JSON.stringify({ ...profile, allowedTools: ['load_skill', 'write_file'] }),
    );
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = new PassThrough();
    let asked = false;
    output.on('data', (d) => {
      if (!asked && d.toString().includes('Autorizar')) {
        asked = true;
        queueMicrotask(() => {
          input.write(answer);
          input.write('/exit\n');
        });
      }
    });
    let approved: boolean | undefined;
    const registry: ToolRegistryContract = {
      get: (name) =>
        name === 'write_file'
          ? {
              name,
              description: 'test',
              parametersSchema: {},
              requiresApproval: true,
              execute: vi.fn(),
            }
          : undefined,
      getToolDefinitions: vi.fn(),
      register: vi.fn(),
      async execute(name, args, ctx) {
        approved = await ctx.requestApproval(name);
        return String(approved);
      },
    };
    const mock = new MockProvider({ steps: [call('write_file', {}), echo] });
    const done = main(false, root, input, output, { registry, provider: () => mock });
    input.write('/agent coder\nrun\n');
    await done;
    expect(asked).toBe(true);
    expect(approved).toBe(false);
  },
);

it('renders narrow and untrusted output without terminal escapes', async () => {
  const stream = Object.assign(new PassThrough(), { columns: 24, isTTY: true });
  let text = '';
  stream.on('data', (chunk) => {
    text += chunk.toString();
  });
  vi.stubEnv('NO_COLOR', '1');
  try {
    const { print } = terminal(stream, true);
    const app = session(context(), {}, 'demo', true);
    for (const cmd of [
      '/stats',
      '/agents',
      '/inspect agent coder',
      '/permissions',
      '/skills',
      '/usage',
      '/help',
      '/session',
    ])
      print((await app.handle(cmd))!, commandTone(cmd));
    print('\x1b[31mtest\x1b[0m\u202e');
    expect(text).not.toMatch(/[{}\x1b\u202e]/);
    expect(text).toContain('pendientes');
    expect(text.split('\n').every((l) => l.length <= 24)).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});
