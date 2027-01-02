import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import type { ExecutionLogger, TokenUsage } from '../core/types.js';
import type { Orchestrator } from '../agents/orchestrator.js';
import { SUPPORTED_PROVIDERS } from '../models/index.js';

export function monitor(sink: ExecutionLogger, id: string = randomUUID()) {
  const start = Date.now();
  const totals = {
    turnos: 0,
    solicitudes: 0,
    ejecuciones: 0,
    herramientas: 0,
    delegaciones: 0,
    errores: 0,
    latenciaAcumuladaMs: 0,
  };
  const usage: TokenUsage = {};
  const events: string[] = [];
  const logger: ExecutionLogger = {
    flush: () => sink.flush(),
    log(event, data) {
      sink.log(event, data);
      if (event === 'prompt') {
        totals.ejecuciones++;
        if (!data.parent) totals.turnos++;
        else totals.delegaciones++;
      }
      if (event === 'inference') totals.solicitudes++;
      if (event === 'tool_call') totals.herramientas++;
      if (
        ['error', 'session_error', 'tool_denied', 'loop_limit'].includes(event) ||
        data.success === false
      )
        totals.errores++;
      if (['model_response', 'error'].includes(event) && typeof data.durationMs === 'number')
        totals.latenciaAcumuladaMs += data.durationMs;
      if (event === 'model_response' && data.usage && typeof data.usage === 'object') {
        for (const key of ['promptTokens', 'completionTokens', 'totalTokens'] as const) {
          const n = Reflect.get(data.usage, key);
          if (typeof n === 'number') usage[key] = (usage[key] ?? 0) + n;
        }
      }
      events.push(
        [
          Date.now() - start + 'ms',
          event,
          data.agent,
          data.provider,
          data.target,
          data.tool,
          data.skillName,
          data.stopReason,
          data.success === false ? 'falló' : '',
          typeof data.durationMs === 'number' ? data.durationMs + 'ms' : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      if (events.length > 200) events.shift();
    },
  };
  return {
    logger,
    usage,
    trace: () => events.join('\n'),
    snapshot: () => ({
      id,
      duraciónMs: Date.now() - start,
      ...totals,
      proveedorTokens: { ...usage },
    }),
  };
}

import { externalTools as pending } from '../agents/policy.js';
export function permissions(engine: Orchestrator, id: string) {
  return engine.permissions(id);
}
export function doctor(engine: Orchestrator) {
  const {
    registradas: registered,
    disponibles,
    pendientes,
  } = permissions(engine, engine.ctx.activeAgent);
  return [
    'Node ' +
      process.version +
      ' · workspace ' +
      (statSync(engine.ctx.workspaceRoot).isDirectory() ? 'OK' : 'inválido'),
    'Perfiles ' + engine.agents.list().length + ' · skills ' + engine.skills.search().length,
    'Adaptadores locales (sin comprobar conexión) ' +
      SUPPORTED_PROVIDERS.map((n) =>
        n === 'mock' || n === 'ollama'
          ? n
          : n + (process.env[n.toUpperCase() + '_API_KEY']?.trim() ? ' configurado' : ' sin clave'),
      ).join(', '),
    'Registro central ' + (engine.options.registry ? 'inyectado' : 'pendiente'),
    'Registradas ' + registered.join(', '),
    'Pendientes del registro  ' +
      (pending.filter((n) => !registered.includes(n)).join(', ') || '—'),
    'En uso por ' + engine.ctx.activeAgent + '  ' + (disponibles.join(', ') || '—'),
    'Previstas sin habilitar  ' + (pendientes.join(', ') || '—'),
  ].join('\n');
}
