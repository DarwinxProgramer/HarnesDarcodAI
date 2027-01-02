import { it, expect } from 'vitest';
import { AgentLoader } from '../src/agents/agent-loader.js';
import { SkillLoader } from '../src/skills/skill-loader.js';
import { fixture } from './fixtures.js';

const agents = new AgentLoader(new SkillLoader(process.cwd()));
const base = { ...agents.get('architect'), defaultSkills: [] as string[] };
it('isolates permissions and validates references', () => {
  agents.get('architect').allowedTools.push('write_file');
  expect(agents.get('architect').allowedTools).toEqual(['load_skill']);
  expect(agents.get('reviewer').defaultSkills).toEqual(['code-review']);
});
it.each([
  '{',
  '{}',
  ...[
    { maxIterations: 0 },
    { maxIterations: 11 },
    { maxIterations: 1.5 },
    { defaultSkills: ['missing'] },
    { allowedTools: ['write_file'] },
    { allowedTools: ['delegate_to_agent'] },
    { modelProvider: 'unknown' },
  ].map((change) => JSON.stringify({ ...base, ...change })),
])('rejects bad profile %#', (data) => {
  const { root, put } = fixture();
  put('agents/test.json', data);
  expect(() => new AgentLoader(new SkillLoader(root))).toThrow();
});
it('rejects duplicates', () => {
  const { root, put } = fixture();
  for (const f of ['a', 'b'])
    put('agents/' + f + '.json', JSON.stringify({ ...base, defaultSkills: [] }));
  expect(() => new AgentLoader(new SkillLoader(root))).toThrow(/duplicado/);
});
it('rejects unregistered tools even for a role that could use them', () => {
  const { root, put } = fixture();
  put('agents/coder.json', JSON.stringify({ ...base, id: 'coder', allowedTools: ['write_file'] }));
  expect(() => new AgentLoader(new SkillLoader(root))).toThrow(/Herramienta/);
});
