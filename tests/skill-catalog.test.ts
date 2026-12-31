import { expect, it } from 'vitest';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { session } from '../src/cli/commands.js';
import { MockProvider } from '../src/models/index.js';
import { SkillLoader } from '../src/skills/skill-loader.js';
import { call, context, echo, fixture, workspace } from './fixtures.js';

const body = readFileSync('skills/code-review.md', 'utf8');

const guide = '---\nname: nueva\ndescription: ensayo\ntags: [qa]\n---\nDatos';

it('preserves the previous pair of catalogs and history after either reload fails', async () => {
  const { root, put } = workspace();
  const app = session(context(root));
  await app.handle('previo');
  put('skills/nueva.md', 'bad');
  expect(await app.handle('/reload')).toContain('nueva.md');
  expect(await app.handle('/skills')).toContain('debugging');
  put('skills/nueva.md', guide);
  put('agents/mal.json', '{');
  expect(await app.handle('/reload')).toContain('rechazada');
  expect(await app.handle('/skills')).not.toContain('nueva');
  expect(await app.handle('/history')).toBe('previo');
  unlinkSync(join(root, 'agents/mal.json'));
  await app.handle('/reload');
  expect(await app.handle('/skill nueva')).toBe('Datos');
  expect(await app.handle('/history')).toContain('vacío');
});

it.each(['[qa, QA]', '[&a qa, *a]', '['.repeat(200) + 'qa' + ']'.repeat(200)])(
  'refuses ambiguous or nested tags %#',
  (tags) => {
    const { root, put } = fixture();
    put('skills/b.md', guide.replace('[qa]', tags));
    expect(() => new SkillLoader(root)).toThrow(/inválida/);
  },
);

it('rejects changed metadata and case-folded collisions', () => {
  const { root, put } = fixture();
  put('skills/a.md', guide);
  const loader = new SkillLoader(root);
  put('skills/a.md', guide.replace('ensayo', 'cambio'));
  expect(() => loader.load('nueva')).toThrow(/Recargue/);
  put('skills/b.md', guide.replace('nueva', 'NUEVA'));
  expect(() => loader.reload()).toThrow(/duplicada/);
  expect(loader.getSkillsCatalog()).toContain('ensayo');
});

it('distinguishes an already loaded snapshot from an unavailable guide', async () => {
  const { root, put } = workspace();
  const app = session(context(root));
  const old = await app.handle('/skill code-review');
  put('skills/code-review.md', '---\nname: [');
  put('skills/debugging.md', 'bad');
  expect(await app.handle('/reload')).toContain('rechazada');
  expect(await app.handle('/skills')).toContain('no disponible');
  expect(await app.handle('/skill code-review')).toContain(old);
  expect(await app.handle('/skill debugging')).toContain('no disponible');
  put('skills/code-review.md', body + 'NEW');
  expect(await app.handle('/skill code-review')).not.toContain('NEW');
  put('skills/debugging.md', readFileSync('skills/debugging.md', 'utf8'));
  expect(await app.handle('/reload')).toContain('recargados');
  expect(await app.handle('/skill code-review')).toContain('NEW');
  unlinkSync(join(root, 'skills/code-review.md'));
  expect(await app.handle('/reload')).toContain('rechazada');
  expect(await app.handle('/skill code-review')).toContain('no disponible');
});

it('never offers stale instructions to the model', async () => {
  const { root, put } = workspace();
  const mock = new MockProvider({
    steps: [call('load_skill', { skillName: 'code-review' }), echo],
  });
  const app = session(context(root), { provider: () => mock });
  await app.handle('/skill code-review');
  put('skills/code-review.md', body.replace('description:', 'description: Cambio '));
  put('agents/broken.json', 'bad');
  expect(await app.handle('/reload')).toContain('rechazada');
  expect(await app.handle('/inspect skill code-review')).toContain('no disponible');
  expect(await app.handle('review')).toContain('no disponible');
  expect(mock.recordedCalls[0]!.messages[0]!.content).not.toContain('code-review');
  unlinkSync(join(root, 'agents/broken.json'));
  expect(await app.handle('/reload')).toContain('recargados');
  expect(await app.handle('/skills')).toContain('Cambio');
});

it('evicts earlier copies once 16 distinct guides have been loaded', async () => {
  const { root, put } = workspace();
  for (let i = 0; i < 17; i++)
    put('skills/g' + i + '.md', body.replace('name: code-review', 'name: g' + i));
  const app = session(context(root));
  for (let i = 0; i < 17; i++) await app.handle('/skill g' + i);
  put('skills/g0.md', 'bad');
  put('skills/g16.md', 'bad');
  expect(await app.handle('/skill g0')).not.toContain('copia anterior');
  expect(await app.handle('/skill g16')).toContain('copia anterior');
});
