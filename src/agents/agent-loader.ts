import { z } from 'zod';
import type { AgentConfig, ToolRegistryContract } from '../core/types.js';
import { SUPPORTED_PROVIDERS } from '../models/index.js';
import { identifier, type SkillLoader } from '../skills/skill-loader.js';
import { files, read } from '../skills/files.js';

const text = z.string().trim().min(1);
const names = z.array(identifier).refine((a) => new Set(a).size === a.length);
const schema = z.strictObject({
  id: identifier,
  name: text,
  description: text,
  modelProvider: z.enum(SUPPORTED_PROVIDERS),
  modelName: text,
  systemPrompt: text,
  allowedTools: names,
  defaultSkills: names,
  maxIterations: z.number().int().min(1).max(10),
});
import { permitted } from './policy.js';
export class AgentLoader {
  private profiles = new Map<string, AgentConfig>();
  constructor(skills: SkillLoader, registry?: ToolRegistryContract) {
    for (const file of files(skills.root, 'agents', '.json')) {
      const agent = schema.parse(JSON.parse(read(skills.root, 'agents', file)));
      if (
        this.list().some(
          (id) => id.normalize('NFKC').toLowerCase() === agent.id.normalize('NFKC').toLowerCase(),
        )
      )
        throw Error('Agente duplicado');
      if (agent.defaultSkills.some((n) => !skills.has(n))) throw Error('Skill desconocida');
      if (agent.defaultSkills.length && !agent.allowedTools.includes('load_skill'))
        throw Error('Falta load_skill');
      for (const name of agent.allowedTools) {
        if (
          !permitted(agent.id, name) ||
          (!['load_skill', 'delegate_to_agent'].includes(name) && !registry?.get(name))
        )
          throw Error('Herramienta desconocida o prohibida');
      }
      for (const action of ['write_file', 'run_command'])
        if (agent.allowedTools.includes(action) && !registry?.get(action)?.requiresApproval)
          throw Error('Falta aprobación');
      this.profiles.set(agent.id, agent);
    }
  }
  list() {
    return [...this.profiles.keys()];
  }
  get(id: string) {
    const agent = this.profiles.get(id);
    if (!agent) throw Error('Agente desconocido');
    return structuredClone(agent);
  }
}
