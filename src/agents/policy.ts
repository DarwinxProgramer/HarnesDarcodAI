import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AgentConfig, ToolRegistryContract } from '../core/types.js';
import { read } from '../skills/files.js';
import { identifier } from '../skills/skill-loader.js';

const local = ['load_skill', 'delegate_to_agent'];
const reads = ['read_file', 'list_directory', 'search_files'];
const sensitive = ['write_file', 'run_command'];
export const externalTools = [...reads, ...sensitive];
const unique = z.array(identifier).refine((a) => new Set(a).size === a.length);
const policy = z.strictObject({ targets: unique, optional: z.record(identifier, unique) });
export function permitted(id: string, name: string) {
  return (
    reads.includes(name) ||
    name === 'load_skill' ||
    (id === 'coder' && sensitive.includes(name)) ||
    (id === 'orchestrator' && name === 'delegate_to_agent')
  );
}
// Trusted installation policy is separate from the profiles being evaluated.
export function loadPolicy(root = fileURLToPath(new URL('../../', import.meta.url))) {
  const config = policy.parse(JSON.parse(read(root, 'agents', 'access.policy')));
  if (config.targets.includes('orchestrator')) throw Error('Destino circular');
  for (const [id, names] of Object.entries(config.optional)) {
    if (names.some((name) => !externalTools.includes(name) || !permitted(id, name)))
      throw Error('Capacidad opcional prohibida');
  }
  return config;
}
export function capabilities(
  agent: AgentConfig,
  config: ReturnType<typeof loadPolicy>,
  registry?: ToolRegistryContract,
) {
  const conocidas = [...local, ...externalTools];
  const definitions = new Map(externalTools.map((n) => [n, registry?.get(n)]));
  const registradas = conocidas.filter((n) => local.includes(n) || definitions.get(n)?.name === n);
  const optional = Object.hasOwn(config.optional, agent.id) ? config.optional[agent.id]! : [];
  const previstas = [...new Set([...agent.allowedTools, ...optional])];
  const autorizadas = previstas.filter((n) => permitted(agent.id, n));
  const disponibles = autorizadas.filter(
    (n) =>
      registradas.includes(n) &&
      (!sensitive.includes(n) || definitions.get(n)?.requiresApproval === true),
  );
  return {
    declaradas: agent.allowedTools,
    previstas,
    conocidas,
    registradas,
    autorizadas,
    disponibles,
    pendientes: autorizadas.filter((n) => !disponibles.includes(n)),
  };
}
export interface ModelSelectionOverride {
  provider: string;
  model?: string;
  inherit?: boolean;
}

export type ManualModelOverride = string | ModelSelectionOverride;

export function isPersistentOverride(override?: ManualModelOverride): boolean {
  if (!override) return false;
  if (typeof override === 'string') return override === 'mock';
  return override.provider === 'mock' || override.inherit === true;
}

export function selection(agent: AgentConfig, manual?: ManualModelOverride, child = false) {
  if (!manual) {
    return { name: agent.modelProvider, model: agent.modelName };
  }
  const normalized: ModelSelectionOverride =
    typeof manual === 'string'
      ? { provider: manual, inherit: manual === 'mock' }
      : manual;
  const inherit = normalized.provider === 'mock' || normalized.inherit === true;
  if (child && !inherit) {
    return { name: agent.modelProvider, model: agent.modelName };
  }
  const name = normalized.provider;
  const model = normalized.model ?? (name === agent.modelProvider ? agent.modelName : 'default');
  return { name, model };
}
