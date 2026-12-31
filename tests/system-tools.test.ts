import { it, expect, vi } from 'vitest';
import { systemTools, scopedTools } from '../src/tools/system.tools.js';
import { SkillLoader } from '../src/skills/skill-loader.js';
import { context } from './fixtures.js';

it('validates input, workspace and caller before dispatch', async () => {
  const ctx = context();
  const run = vi.fn(async () => 'done');
  const [load, delegate] = systemTools(new SkillLoader(process.cwd()), run);
  expect(await load!.execute({ skillName: 'code-review' }, ctx)).toContain('Procedimiento');
  for (const skillName of ['../file', 'missing', 3])
    await expect(load!.execute({ skillName }, ctx)).rejects.toThrow();
  await expect(load!.execute({ skillName: 'debugging' }, context('src'))).rejects.toThrow();
  await expect(delegate!.execute({ agentId: 'coder', task: ' ' }, ctx)).rejects.toThrow();
  ctx.activeAgent = 'architect';
  await expect(delegate!.execute({ agentId: 'coder', task: 'x' }, ctx)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  await expect(scopedTools([load!], []).execute('load_skill', {}, ctx)).rejects.toThrow();
});
