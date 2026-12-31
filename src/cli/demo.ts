import { MockProvider } from '../models/index.js';
import type { Tone } from './render.js';
import type { Message } from '../core/types.js';
import type { session } from './commands.js';

const scenarios: [string, RegExp][] = [
  ['/doctor', /workspace OK/],
  ['/skills', /code-review/],
  ['/skill code-review', /Procedimiento/],
  ['/agent orchestrator', /orchestrator/],
  ['Delega a coder', /Coder propone/],
  ['/agent architect', /architect/],
  ['Intenta escribir', /write_file.*not allowed/],
  ['/agent reviewer', /reviewer/],
  ['Revisa según la guía', /Reviewer · falta/],
  ['Intenta ejecutar', /run_command.*not allowed/],
  ['/agent inexistente', /Error de sesión/],
  ['/status', /reviewer/],
  ['/agent orchestrator', /orchestrator/],
  ['Intenta un ciclo', /Ciclo de delegación/],
  ['Agota el presupuesto', /Presupuesto agotado/],
  ['Simula fallo', /Fallo del proveedor/],
  ['Recupera el turno', /Recuperado/],
  ['/stats', /"solicitudes": 23/],
  ['/exit', /^$/],
];
export const script = scenarios.map(([line]) => line);
export function demonstration() {
  const call = (name: string, args: Record<string, unknown>) => ({
    content: '',
    toolCalls: [{ id: name, name, arguments: args }],
  });
  const observation = (messages: Message[]) => ({ content: messages.at(-1)!.content });
  const delegate = (agentId: string) =>
    call('delegate_to_agent', { agentId, task: 'Propón una mejora' });
  const mock = new MockProvider({
    steps: [
      delegate('coder'),
      (messages, tools) => ({
        content:
          messages.length === 2 &&
          messages[0]?.role === 'system' &&
          messages[1]?.content === 'Propón una mejora' &&
          !tools.some((t) => t.name === 'delegate_to_agent')
            ? 'Coder propone validar entradas antes de procesarlas.'
            : 'Aislamiento incorrecto',
      }),
      observation,
      call('write_file', { path: 'demo.txt' }),
      observation,
      call('load_skill', { skillName: 'code-review' }),
      (messages) => ({
        content:
          messages.at(-1)?.role === 'tool' &&
          messages.at(-1)?.content.includes('Comprobación') &&
          !messages[0]?.content.includes('## Comprobación')
            ? 'Reviewer · falta el diff para verificar riesgos y pruebas de regresión.'
            : 'Guía no disponible',
      }),
      call('run_command', {}),
      observation,
      delegate('orchestrator'),
      observation,
      delegate('coder'),
      ...Array.from({ length: 9 }, () => call('load_skill', { skillName: 'debugging' })),
      new Error('Fallo simulado'),
      { content: 'Recuperado' },
    ],
  });
  return () => mock;
}

export async function evaluate(
  app: Pick<ReturnType<typeof session>, 'handle' | 'snapshot'>,
  print: (line: string, tone?: Tone) => void,
) {
  let failures = 0;
  for (const [line, expected] of scenarios) {
    const before = app.snapshot();
    print('> ' + line, 'meta');
    const actual = await app.handle(line);
    const after = app.snapshot();
    const calls = after.solicitudes - before.solicitudes;
    const children = after.delegaciones - before.delegaciones;
    const passed =
      expected.test(actual ?? '') &&
      (line !== '/exit' || actual === null) &&
      (line !== 'Delega a coder' || (children === 1 && calls === 3)) &&
      (line !== 'Agota el presupuesto' || (calls === 10 && children === 1));
    if (!passed) failures++;
    if (actual) print(actual);
    print(
      [
        passed ? 'OK' : 'FALLO',
        ...(passed ? [] : ['esperado ' + String(expected)]),
        after.duraciónMs - before.duraciónMs + ' ms',
        calls + ' solicitudes',
        children + ' delegaciones',
      ].join(' · '),
      passed ? 'success' : 'error',
    );
  }
  print('Evaluación · ' + (scenarios.length - failures) + ' aprobados · ' + failures + ' fallidos');
  if (failures) throw Error('Evaluación fallida');
}
