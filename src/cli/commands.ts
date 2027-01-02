import type { ExecutionContext } from '../core/types.js';
import { Orchestrator, type Options } from '../agents/orchestrator.js';
import { SUPPORTED_PROVIDERS } from '../models/index.js';

import { doctor, permissions, monitor } from './diagnostics.js';
import { fields } from './render.js';
import { selection } from '../agents/policy.js';
const help = [
  'DARCODai · ayuda',
  'Sesión   /status /session /doctor /version /clear /reload /exit',
  'Agentes  /agents /agent <id> /permissions /tools /inspect agent <id>',
  'Guías    /skills /skill <nombre> /inspect skill <nombre>',
  'Modelo   /model <' + SUPPORTED_PROVIDERS.join('|') + '|default> /cancel',
  'Datos    /context /compact /usage /stats /trace /history /help',
  'Usa /model mock para toda la sesión o /model default para restaurar el perfil.',
].join('\n');
export const version = 'DARCODai 0.1.0';

export function session(
  context: ExecutionContext,
  options: Options = {},
  sessionId?: string,
  interactive = false,
) {
  const show = (v: Record<string, unknown>) =>
    interactive ? fields(v) : JSON.stringify(v, null, 2);
  const metrics = monitor(context.logger, sessionId);
  const { usage } = metrics;
  const ctx = { ...context, logger: metrics.logger };
  let active: AbortController | undefined;
  function cancel() {
    if (!active) return 'Sin turno activo';
    active.abort();
    ctx.logger.log('cancel_requested', {});
    return 'Cancelación local solicitada · esperando al proveedor';
  }
  let engine = new Orchestrator(ctx, options);
  let history = engine.context(ctx.activeAgent);
  let override: string | undefined;
  const status = () => {
    const agent = engine.agents.get(ctx.activeAgent);
    return [
      version,
      agent.id,
      selection(agent, override).name,
      selection(agent, override).model,
      ctx.workspaceRoot.split(/[\\/]/).at(-1),
      permissions(engine, ctx.activeAgent).disponibles.join(', '),
    ].join(' · ');
  };
  async function handle(input: string): Promise<string | null> {
    const line = input.trim();
    if (!line) return '';
    if (line === '/cancel') return cancel();
    if (active) return 'Turno activo · /cancel';
    if (!line.startsWith('/')) {
      const controller = new AbortController();
      active = controller;
      try {
        const candidate = engine.context(ctx.activeAgent);
        for (const message of history.getHistory()) candidate.addMessage(message);
        const { finalResponse: answer, stopReason } = await engine.runTurn(
          line,
          candidate,
          override,
          controller.signal,
        );
        const excessive = candidate.estimateTokens() > candidate.getMaxTokens();
        if (stopReason === 'completed' && !controller.signal.aborted && !excessive) {
          history = candidate;
        } else {
          ctx.logger.log('history_discarded', {
            stopReason,
            cancelled: controller.signal.aborted,
            excessive,
          });
          if (controller.signal.aborted) return 'Turno cancelado localmente';
          if (excessive) return answer + '\nAviso · turno excesivo sin guardar';
        }
        return answer;
      } finally {
        active = undefined;
      }
    }
    const [cmd = '', arg = '', extra] = line.split(/\s+/);
    if (cmd === '/inspect' && extra && line.split(/\s+/).length === 3) {
      if (arg === 'agent') {
        const { systemPrompt, ...profile } = engine.agents.get(extra);
        return show({ ...profile, ...permissions(engine, extra) });
      }
      if (arg === 'skill') {
        if (engine.skills.state(extra) !== 'disponible') return 'Skill no disponible · /reload';
        const { content, filePath, ...info } = engine.skills.load(extra);
        return show({
          ...info,
          disponible: true,
          bytesCuerpo: Buffer.byteLength(content),
          carga: 'bajo demanda',
        });
      }
    }
    if (extra || !!arg !== ['/agent', '/model', '/skill'].includes(cmd))
      return 'Argumentos inválidos · /help';
    switch (cmd) {
      case '/exit':
        return null;
      case '/doctor':
        return status() + '\n' + doctor(engine);
      case '/permissions':
        return show(permissions(engine, ctx.activeAgent));
      case '/stats':
        return show(metrics.snapshot());
      case '/trace':
        return metrics.trace();
      case '/session':
        return status() + '\n' + show(metrics.snapshot()) + '\n' + (await handle('/context'));
      case '/help':
        return help;
      case '/version':
        return version;
      case '/status':
        return status();
      case '/agents':
        return engine.agents
          .list()
          .map((id) =>
            interactive
              ? (id === ctx.activeAgent ? '› ' : '  ') +
                id +
                '  ' +
                engine.agents.get(id).description
              : id,
          )
          .join(interactive ? '\n' : ', ');
      case '/skills':
        return engine.skills.getSkillsCatalog(true);
      case '/skill':
        return engine.skills.preview(arg);
      case '/tools':
        return permissions(engine, ctx.activeAgent).disponibles.join(', ');
      case '/context':
        return history.estimateTokens() + '/' + history.getMaxTokens() + ' tokens estimados';
      case '/usage':
        return Object.keys(usage).length ? show({ ...usage }) : 'Sin métricas del proveedor';
      case '/history':
        return (
          history
            .getHistory()
            .filter((m) => m.role === 'user')
            .map((m) => m.content)
            .join('\n') || 'Historial vacío'
        );
      case '/compact':
        return show({ ...history.compactIfNeeded() });
      case '/clear':
        history.clear();
        return 'Historial vacío';
      case '/reload': {
        const next = new Orchestrator(ctx, options);
        history = next.context(ctx.activeAgent);
        engine = next;
        return 'Catálogos recargados · historial vacío';
      }
      case '/model':
        if (arg !== 'default' && !SUPPORTED_PROVIDERS.some((n) => n === arg))
          return 'Proveedor desconocido';
        override = arg === 'default' ? undefined : arg;
        history.clear();
        ctx.logger.log('provider_changed', { provider: arg });
        return status();
      case '/agent':
        history = engine.context(arg);
        ctx.activeAgent = arg;
        if (override !== 'mock') override = undefined;
        ctx.logger.log('agent_changed', { agent: arg });
        return status();

      default:
        return 'Comando desconocido · /help';
    }
  }
  return {
    agent: () => ctx.activeAgent,
    status,
    cancel,
    snapshot: metrics.snapshot,
    async handle(input: string) {
      try {
        return await handle(input);
      } catch (error) {
        ctx.logger.log('session_error', {});
        if (input.trim() === '/reload')
          return (
            'Recarga rechazada · índice anterior conservado. Las guías modificadas quedan fuera de uso. ' +
            (error instanceof Error && /^Skill (inválida|duplicada):/.test(error.message)
              ? error.message
              : 'Revise agentes y referencias')
          );
        return 'Error de sesión · revise perfil, skill y configuración';
      }
    },
  };
}
