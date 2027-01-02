import { exec } from 'node:child_process';
import { z } from 'zod';
import type { ToolDefinition } from '../core/types.js';
import { resolveSafePath } from './guardrails.js';

export const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
export const MAX_SHELL_OUTPUT_CHARS = 16_000;
const MAX_BUFFER_BYTES = 1024 * 1024;

export const runCommandSchema = z.object({
  command: z.string().trim().min(1),
  cwd: z.string().trim().optional(),
  timeoutMs: z.number().int().min(100).max(DEFAULT_SHELL_TIMEOUT_MS).optional(),
});

function truncateOutput(text: string): string {
  if (text.length <= MAX_SHELL_OUTPUT_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_SHELL_OUTPUT_CHARS)}\n... [output truncated after ${MAX_SHELL_OUTPUT_CHARS} characters]`;
}

function killProcessTree(pid: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (process.platform === 'win32') {
      exec(`taskkill /pid ${pid} /T /F`, { windowsHide: true }, () => resolve());
      return;
    }
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process already exited.
      }
    }
    resolve();
  });
}

export function createRunCommandTool(options: { timeoutMs?: number } = {}): ToolDefinition {
  const defaultTimeout = Math.max(
    100,
    Math.min(options.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS, DEFAULT_SHELL_TIMEOUT_MS),
  );

  return {
    name: 'run_command',
    description:
      'Executes a shell command inside the workspace with a strict maximum timeout of 30 seconds.',
    parametersSchema: runCommandSchema,
    requiresApproval: true,
    async execute(args, context) {
      const parsed = runCommandSchema.parse(args);
      const safeCwd = resolveSafePath(parsed.cwd ?? '.', context.workspaceRoot);
      const effectiveTimeout = Math.min(parsed.timeoutMs ?? defaultTimeout, DEFAULT_SHELL_TIMEOUT_MS);

      return new Promise<string>((resolve) => {
        let settled = false;
        let timedOut = false;

        const child = exec(
          parsed.command,
          {
            cwd: safeCwd,
            maxBuffer: MAX_BUFFER_BYTES,
            windowsHide: true,
          },
          (error, stdout, stderr) => {
            if (settled || timedOut) {
              return;
            }
            settled = true;
            clearTimeout(timer);

            const sections: string[] = [];
            const killedByTimeout = timedOut || Boolean(error && error.killed);
            const exitCode =
              error === null
                ? 0
                : typeof error.code === 'number'
                  ? error.code
                  : 1;

            if (killedByTimeout) {
              sections.push(`Command timed out after ${effectiveTimeout} ms.`);
            }
            sections.push(`Exit code: ${exitCode}`);

            const trimmedStdout = stdout.trim();
            const trimmedStderr = stderr.trim();

            if (trimmedStdout.length > 0) {
              sections.push(`STDOUT:\n${trimmedStdout}`);
            }
            if (trimmedStderr.length > 0) {
              sections.push(`STDERR:\n${trimmedStderr}`);
            }
            if (
              error &&
              !killedByTimeout &&
              trimmedStderr.length === 0 &&
              trimmedStdout.length === 0
            ) {
              sections.push(`ERROR:\n${error.message}`);
            }

            resolve(truncateOutput(sections.join('\n\n')));
          },
        );

        const timer = setTimeout(() => {
          timedOut = true;
          const pid = child.pid;
          if (pid !== undefined) {
            void killProcessTree(pid).finally(() => {
              if (!settled) {
                settled = true;
                resolve(`Command timed out after ${effectiveTimeout} ms.\n\nExit code: 1`);
              }
            });
          } else if (!settled) {
            settled = true;
            resolve(`Command timed out after ${effectiveTimeout} ms.\n\nExit code: 1`);
          }
        }, effectiveTimeout);
      });
    },
  };
}
