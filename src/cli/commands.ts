import type { ExecutionContext } from '../core/types.js';
import { Orchestrator, type Options } from '../agents/orchestrator.js';
import {
  findModelPreset,
  formatModelCatalog,
  SUPPORTED_PROVIDERS,
} from '../models/index.js';

import { doctor, permissions, monitor } from './diagnostics.js';
import { fields } from './render.js';
import {
  isPersistentOverride,
  selection,
  type ManualModelOverride,
} from '../agents/policy.js';
const help = [
  'DARCODai · ayuda',
  'Sesión   /status /session /doctor /version /clear /reload /exit',
  'Agentes  /agents /agent <id> /permissions /tools /inspect agent <id>',
  'Guías    /skills /skill <nombre> /inspect skill <nombre>',
  'Modelo   /models /model <' +
    SUPPORTED_PROVIDERS.join('|') +
    '|preset> [modelo] [--all] | /model default /cancel',
  'Datos    /context /compact /usage /stats /trace /history /help',
  'Usa --all para aplicar el modelo a toda la sesión (incluidos sub-agentes) o /model default para restaurar.',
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
  let override: ManualModelOverride | undefined;
  const status = () => {
    const agent = engine.agents.get(ctx.activeAgent);
    const activeSelection = selection(agent, override);
    const scope =
      typeof override === 'object' && override.inherit && activeSelection.name !== 'mock'
        ? ' · sesión completa'
        : '';
    return [
      version,
      agent.id,
      activeSelection.name,
      activeSelection.model,
      ctx.workspaceRoot.split(/[\\/]/).at(-1),
      permissions(engine, ctx.activeAgent).disponibles.join(', '),
    ].join(' · ') + scope;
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
    const parts = line.split(/\s+/);
    const [cmd = '', arg = '', extra] = parts;
    if (cmd === '/models') {
      if (parts.length !== 1) return 'Argumentos inválidos · /help';
      return formatModelCatalog();
    }
    if (cmd === '/model') {
      const tokens = parts.slice(1);
      const inherit = tokens.includes('--all');
      const positional = tokens.filter((token) => token !== '--all');
      const first = positional[0];
      const second = positional[1];
      if (!first || positional.length > 2) return 'Argumentos inválidos · /help';

      if (first === 'default') {
        if (positional.length !== 1) return 'Argumentos inválidos · /help';
        override = undefined;
        history.clear();
        ctx.logger.log('provider_changed', { provider: 'default', inherit: false });
        return status();
      }

      const preset = positional.length === 1 ? findModelPreset(first) : undefined;
      if (preset) {
        override = { provider: preset.provider, model: preset.model, inherit };
        history.clear();
        ctx.logger.log('provider_changed', {
          provider: preset.provider,
          model: preset.model,
          inherit,
        });
        return status();
      }

      const normalizedProvider = first.toLowerCase();
      if (!SUPPORTED_PROVIDERS.some((n) => n === normalizedProvider)) {
        return 'Proveedor desconocido';
      }
      if (normalizedProvider === 'mock' && positional.length === 1) {
        override = 'mock';
      } else {
        override = {
          provider: normalizedProvider,
          ...(second ? { model: second } : {}),
          inherit,
        };
      }
      history.clear();
      ctx.logger.log('provider_changed', {
        provider: normalizedProvider,
        ...(second ? { model: second } : {}),
        inherit,
      });
      return status();
    }
    if (cmd === '/inspect' && extra && parts.length === 3) {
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
        if (!isPersistentOverride(override)) override = undefined;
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
