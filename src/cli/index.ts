import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { lstatSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { JsonlExecutionLogger } from '../core/index.js';
import { createDefaultToolRegistry } from '../tools/index.js';
import { session } from './commands.js';
import { demonstration, evaluate } from './demo.js';

import type { Options } from '../agents/orchestrator.js';
import { terminal, commandTone, fields, type Tone } from './render.js';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function main(
  demo: boolean,
  root = process.cwd(),
  input: NodeJS.ReadStream | NodeJS.ReadableStream = stdin,
  output: NodeJS.WritableStream = stdout,
  options: Options = {},
) {
  const interactive = 'isTTY' in input && !!input.isTTY;
  const logsDir = join(root, 'logs');
  const { print, prompt: agentPrompt } = terminal(output, interactive);
  let outcome: Tone | undefined;
  mkdirSync(logsDir, { recursive: true });
  if (!lstatSync(logsDir).isDirectory()) throw Error('Directorio de registros inválido');
  const sink = new JsonlExecutionLogger({ logsDir, sessionId: randomUUID() });
  const logger = {
    flush: () => sink.flush(),
    log(event: string, data: Record<string, unknown>) {
      sink.log(event, data);
      if (event === 'error' || event === 'session_error') outcome = 'error';
      if (event === 'external_effect_possible')
        print('Acción externa solicitada · descartar el historial no revierte efectos', 'warning');
      if (event === 'history_discarded') outcome = data.cancelled ? 'warning' : 'error';
      if (event === 'delegate') print('↳ ' + data.agent + ' → ' + data.target, 'delegate');
      if (event === 'skill_loaded') print('· Guía  ' + data.skillName, 'skill');
      if (event === 'tool_call') print('· ' + data.agent + '  ' + data.tool, 'meta');
      if (event === 'tool_denied')
        print('· tool_denied  ' + data.agent + ' · acción bloqueada', 'warning');
      if (event === 'tool_result')
        print(
          '· ' +
            data.tool +
            ' · ' +
            (data.success ? 'completada' : 'falló') +
            ' · ' +
            data.durationMs +
            ' ms',
          data.success ? 'success' : 'error',
        );
      if (event === 'run_end')
        print(
          '· ' + data.agent + ' · ' + data.stopReason + ' · ' + data.durationMs + ' ms',
          data.stopReason === 'completed' ? 'success' : 'error',
        );
      if (data.usage)
        print(
          'Consumo · ' +
            (interactive
              ? fields(Object.fromEntries(Object.entries(data.usage)))
              : JSON.stringify(data.usage)),
          'meta',
        );
    },
  };
  const rl = demo ? undefined : createInterface({ input, output, terminal: interactive });
  let closed = false;
  let approval: AbortController | undefined;
  rl?.on('close', () => approval?.abort());

  try {
    const app: ReturnType<typeof session> = session(
      {
        activeAgent: 'orchestrator',
        workspaceRoot: root,
        logger,
        async requestApproval(action) {
          if (!rl || closed || !interactive) return false;
          print(action, 'warning');
          approval = new AbortController();
          let approved = false;
          try {
            const answer = await rl.question('¿Autorizar? [y/n] ', { signal: approval.signal });
            approved = answer.trim().toLowerCase() === 'y';
            if (answer.trim() === '/cancel') app.cancel();
          } catch (error) {
            if (!approval.signal.aborted) throw error;
          } finally {
            approval = undefined;
          }
          logger.log('approval', { approved });
          return approved;
        },
      },
      demo
        ? { provider: demonstration() }
        : { registry: createDefaultToolRegistry(), ...options },
      sink.getSessionId(),
      interactive && !demo,
    );
    if (demo) {
      print('DEMO · modelo simulado sin red', 'start');
      return await evaluate(app, print);
    }
    let busy = false;
    let cancellations = 0;
    rl?.on('line', (line) => {
      if (busy && line.trim() === '/cancel') {
        cancellations++;
        print(app.cancel(), 'warning');
      }
    });
    rl?.on('SIGINT', () => {
      if (busy) {
        approval?.abort();
        print(app.cancel(), 'warning');
      } else {
        closed = true;
        rl.close();
      }
    });
    print(app.status(), 'start');
    if (interactive) print('/help  comandos   /doctor  diagnóstico   /exit  salir', 'meta');
    const prompt = () => {
      if (rl && interactive && !closed) {
        rl.setPrompt(agentPrompt(app.agent()));
        rl.prompt();
      }
    };
    prompt();
    for await (const line of rl ?? []) {
      if (closed) break;
      if (cancellations && line.trim() === '/cancel') {
        cancellations--;
        continue;
      }
      if (line.trim() && !line.trim().startsWith('/')) print('· Procesando…', 'meta');
      outcome = undefined;
      busy = true;
      const result = await app.handle(line);
      busy = false;
      if (result === null) break;
      if (result) print(result, outcome ?? commandTone(line));
      prompt();
    }
  } finally {
    rl?.close();
    await sink.flush();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.includes('--demo')).catch(() => {
    console.error('Error al abrir o cerrar sesión. Revise catálogos y logs.');
    process.exitCode = 1;
  });
