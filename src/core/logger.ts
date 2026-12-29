import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { ExecutionLogger } from './types.js';

export interface JsonlExecutionLoggerOptions {
  logsDir?: string;
  sessionId?: string;
  now?: () => Date;
}

export interface LogRecord {
  timestamp: string;
  sessionId: string;
  event: string;
  [key: string]: unknown;
}

function formatFilenameTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

export class JsonlExecutionLogger implements ExecutionLogger {
  private readonly logsDir: string;
  private readonly sessionId: string;
  private readonly filePath: string;
  private readonly now: () => Date;
  private writeQueue: Promise<void> = Promise.resolve();
  private dirReady = false;
  private lastWriteError?: unknown;

  constructor(options: JsonlExecutionLoggerOptions = {}) {
    this.now = options.now ?? (() => new Date());
    const startTime = this.now();
    const safeTimestamp = formatFilenameTimestamp(startTime);
    this.sessionId = options.sessionId ?? safeTimestamp;
    this.logsDir = path.resolve(options.logsDir ?? path.resolve(process.cwd(), 'logs'));
    this.filePath = path.join(this.logsDir, `session-${this.sessionId}.jsonl`);
  }

  public getFilePath(): string {
    return this.filePath;
  }

  public getSessionId(): string {
    return this.sessionId;
  }

  public log(event: string, payload: Record<string, unknown>): void {
    const record: LogRecord = {
      ...payload,
      timestamp: this.now().toISOString(),
      sessionId: this.sessionId,
      event,
    };
    const serialized = `${JSON.stringify(record)}\n`;

    this.writeQueue = this.writeQueue.then(async () => {
      try {
        if (!this.dirReady) {
          await mkdir(this.logsDir, { recursive: true });
          this.dirReady = true;
        }
        await appendFile(this.filePath, serialized, 'utf8');
      } catch (error) {
        this.lastWriteError = error;
      }
    });
  }

  public async flush(): Promise<void> {
    await this.writeQueue;
    if (this.lastWriteError !== undefined) {
      const error = this.lastWriteError;
      this.lastWriteError = undefined;
      throw error;
    }
  }
}

export class NoopExecutionLogger implements ExecutionLogger {
  public log(_event: string, _payload: Record<string, unknown>): void {
    // Intentionally silent.
  }

  public async flush(): Promise<void> {
    // Nothing buffered to flush.
  }
}
