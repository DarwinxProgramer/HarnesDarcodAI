import { it, expect } from 'vitest';
import { session } from '../src/cli/commands.js';
import { script, demonstration } from '../src/cli/demo.js';
import { MockProvider } from '../src/models/index.js';
import { call, context } from './fixtures.js';

it('runs the offline demonstration including denial and recovery', async () => {
  const cli = session(context(), { provider: demonstration() });
  const output = [];
  for (const line of script) output.push(await cli.handle(line));
  expect(output.join(' ')).toMatch(
    /Coder propone.*not allowed.*Reviewer.*Error de sesión.*reviewer/s,
  );
  expect(output.at(-1)).toBeNull();
});
it('switches provider, runs skill call through the loop and clears state', async () => {
  const mock = new MockProvider({
    steps: [
      call('load_skill', { skillName: 'code-review' }),
      (m) => ({ content: m.at(-1)!.content, usage: { totalTokens: 42 } }),
    ],
  });
  const cli = session(context(), {
    provider: (name) => {
      expect(name).toBe('gemini');
      return mock;
    },
  });
  expect(cli.status()).toContain('mock');
  expect(await cli.handle('/skills')).toContain('code-review');
  expect(await cli.handle('/model gemini')).toContain('gemini');
  expect(await cli.handle('review')).toContain('Procedimiento');
  expect(mock.recordedCalls[0]!.messages[0]!.content).not.toContain('Procedimiento');
  expect(await cli.handle('/usage')).toContain('42');
  expect(await cli.handle('/history')).toBe('review');
  await cli.handle('/clear');
  expect(await cli.handle('/history')).toContain('vacío');
  await cli.handle('/agent architect');
  expect(await cli.handle('/tools')).toBe('load_skill');
  expect(await cli.handle('/bad')).toContain('desconocido');
  expect(await cli.handle('/agent')).toContain('inválidos');
  expect(await cli.handle('/reload')).toContain('recargados');
  expect(await cli.handle('/exit')).toBeNull();
});
import { PassThrough, Readable } from 'node:stream';
import { cpSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/cli/index.js';
import { fixture } from './fixtures.js';

it.each([true, false])(
  'runs real terminal streams and persists safe JSONL (demo=%s)',
  async (demo) => {
    const { root } = fixture();
    for (const dir of ['agents', 'skills']) cpSync(dir, join(root, dir), { recursive: true });
    const out = new PassThrough();
    let text = '';
    out.on('data', (chunk) => {
      text += chunk.toString();
    });
    await main(
      demo,
      root,
      Readable.from([
        '/help\n/version\n/agents\n/context\n/compact\n/usage\n/model bad\n/cancel\nprivate-input\n',
      ]),
      out,
    );
    const logs = join(root, 'logs');
    const records = readFileSync(join(logs, readdirSync(logs)[0]!), 'utf8');
    expect(records).toContain('run_end');
    expect(records).not.toContain('private-input');
    expect(text).toContain(demo ? 'tool_denied' : 'Mock response.');
    if (!demo) expect(text).toMatch(/estimados.*compacted.*Sin métricas.*desconocido/s);
  },
);
