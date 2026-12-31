import { realpathSync } from 'node:fs';
import { z } from 'zod';
import type { ExecutionContext, ToolDefinition, ToolRegistryContract } from '../core/types.js';
import { identifier, type SkillLoader } from '../skills/skill-loader.js';

const load = z.strictObject({ skillName: identifier });
const delegate = z.strictObject({ agentId: identifier, task: z.string().trim().min(1).max(12000) });
type Delegate = (id: string, task: string, context: ExecutionContext) => Promise<string>;

export function systemTools(skills: SkillLoader, run: Delegate): ToolDefinition[] {
  return [
    {
      name: 'load_skill',
      description: 'Consultar una guía del catálogo',
      requiresApproval: false,
      parametersSchema: load,
      async execute(args, ctx) {
        if (realpathSync(ctx.workspaceRoot) !== realpathSync(skills.root))
          throw Error('Workspace incompatible');
        const { skillName } = load.parse(args);
        const doc = skills.load(skillName);
        ctx.logger.log('skill_loaded', { skillName });
        return doc.content;
      },
    },
    {
      name: 'delegate_to_agent',
      description: 'Delegar una tarea a un especialista',
      requiresApproval: false,
      parametersSchema: delegate,
      async execute(args, ctx) {
        if (ctx.activeAgent !== 'orchestrator') throw Error('Delegación prohibida');
        const { agentId, task } = delegate.parse(args);
        return run(agentId, task, ctx);
      },
    },
  ];
}

// Vista inmutable para un solo agente. El registro externo conserva sus guardrails.
export function scopedTools(
  local: ToolDefinition[],
  allowed: string[],
  external?: ToolRegistryContract,
  signal?: AbortSignal,
): ToolRegistryContract {
  const get = (name: string) => {
    if (!allowed.includes(name)) return undefined;
    const tool = local.find((t) => t.name === name) ?? external?.get(name);
    if (tool?.name !== name) return undefined;
    if (['write_file', 'run_command'].includes(name) && !tool.requiresApproval) return undefined;
    return tool;
  };
  return {
    register() {
      throw Error('Vista inmutable');
    },
    get,
    getToolDefinitions: () => allowed.flatMap((name) => get(name) ?? []),
    async execute(name, args, ctx) {
      signal?.throwIfAborted();
      const tool = get(name);
      if (!tool) throw Error('Herramienta no autorizada');
      if (local.includes(tool)) return tool.execute(args, ctx);

      if (!external) throw Error('Registro ausente');
      if (['write_file', 'run_command'].includes(name))
        ctx.logger.log('external_effect_possible', { tool: name });
      return external.execute(name, args, ctx, allowed);
    },
  };
}
