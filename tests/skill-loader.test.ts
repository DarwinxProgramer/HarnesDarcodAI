import { it, expect } from 'vitest';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { SkillLoader } from '../src/skills/skill-loader.js';
import { fixture } from './fixtures.js';

const valid = '---\r\nname: guía\r\ndescription: "Revisar: código"\r\ntags: [QA]\r\n---\r\nSecreto';
it('indexes summaries, searches and reloads without caching bodies', () => {
  const { root, put } = fixture();
  put('skills/a.md', valid);
  const loader = new SkillLoader(root);
  expect(loader.getSkillsCatalog()).toBe('- guía — Revisar: código');
  for (const q of ['guía', 'CÓDIGO', 'qa']) expect(loader.search(q)).toHaveLength(1);
  put('skills/a.md', valid + ' nuevo');
  expect(loader.load('guía').content).toBe('Secreto nuevo');
  put('skills/b.md', valid);
  expect(() => loader.reload()).toThrow(/duplicada/);
  unlinkSync(join(root, 'skills/a.md'));
  expect(() => loader.load('guía')).toThrow();
  loader.reload();
  expect(loader.load('guía').filePath).toBe('b.md');
  for (const n of ['../a', 'C:\\Windows', 'desconocida']) expect(() => loader.load(n)).toThrow();
});
it.each([
  '',
  '---\nname: x\n---\nbody',
  valid.replace('[QA]', '['),
  valid.repeat(1000),
  valid.replace('Secreto', ''),
])('rejects malformed skill %#', (data) => {
  const { root, put } = fixture();
  put('skills/a.md', data);
  expect(() => new SkillLoader(root)).toThrow();
});
import { symlinkSync, mkdirSync } from 'node:fs';
it('rejects a redirected catalog directory even with valid data', () => {
  const { root } = fixture();
  const nested = join(root, 'nested');
  mkdirSync(nested);
  symlinkSync(join(root, 'skills'), join(nested, 'skills'), 'junction');
  expect(() => new SkillLoader(nested)).toThrow(/autorizado/);
});
