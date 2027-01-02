import { Chalk } from 'chalk';
import { stripVTControlCharacters } from 'node:util';

export type Tone =
  'start' | 'agent' | 'skill' | 'delegate' | 'success' | 'warning' | 'error' | 'meta' | 'text';
const tones = new Map<string, Tone>([
  ['/agent', 'agent'],
  ['/agents', 'agent'],
  ['/skills', 'skill'],
  ['/skill', 'skill'],
  ['/status', 'start'],
  ['/doctor', 'start'],
  ['/clear', 'success'],
  ['/stats', 'meta'],
  ['/trace', 'meta'],
]);
export function commandTone(line: string): Tone {
  const [cmd = '', type] = line.trim().split(/\s+/);
  if (cmd === '/inspect') return type === 'agent' ? 'agent' : 'skill';
  return tones.get(cmd) ?? 'text';
}
export function fields(value: Record<string, unknown>, indent = ''): string {
  return Object.entries(value)
    .map(([key, v]) => {
      const label = indent + key + '  ';
      if (Array.isArray(v)) return label + (v.join(', ') || '—');
      if (v && typeof v === 'object')
        return (
          label +
          '\n' +
          (fields(Object.fromEntries(Object.entries(v)), indent + '  ') || indent + '  —')
        );
      return label + String(v);
    })
    .join('\n');
}
export function terminal(output: NodeJS.WritableStream, interactive: boolean) {
  const tty = interactive && 'isTTY' in output && !!output.isTTY;
  const color = tty && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
  const chalk = new Chalk({ level: color ? 1 : 0 });
  const palette = {
    start: chalk.bold.cyan,
    agent: chalk.blue,
    skill: chalk.magenta,
    delegate: chalk.cyanBright,
    success: chalk.green,
    warning: chalk.yellow,
    error: chalk.red,
    meta: chalk.gray,
    text: chalk,
  };
  const clean = (text: string) =>
    stripVTControlCharacters(text).replace(
      /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
      '',
    );
  function print(text: string, tone: Tone = 'text') {
    const width = tty && 'columns' in output ? Number(output.columns) : 0;
    const lines = clean(text).split('\n');
    const wrapped: string[] = [];
    for (const line of lines) {
      if (width < 12 || line.length < width) {
        wrapped.push(line);
        continue;
      }
      const chars = Array.from(line);
      for (let i = 0; i < chars.length; i += width - 1)
        wrapped.push(chars.slice(i, i + width - 1).join(''));
    }
    output.write(palette[tone](wrapped.join('\n')) + '\n');
  }
  return { print, prompt: (agent: string) => palette.agent(clean(agent)) + ' › ' };
}
