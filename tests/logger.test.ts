import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  JsonlExecutionLogger,
  NoopExecutionLogger,
  type LogRecord,
} from '../src/core/logger.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'darcodai-logger-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('JsonlExecutionLogger', () => {
  it('creates logsDir automatically and uses a Windows-safe session filename', async () => {
    const baseDir = await createTempDir();
    const nestedLogsDir = path.join(baseDir, 'nested', 'logs');
    const fixedDate = new Date('2026-12-29T18:30:45.123Z');

    const logger = new JsonlExecutionLogger({
      logsDir: nestedLogsDir,
      now: () => fixedDate,
    });

    const filename = path.basename(logger.getFilePath());
    expect(filename).toBe('session-2026-12-29T18-30-45-123Z.jsonl');
    expect(filename).not.toContain(':');

    logger.log('session_start', { activeAgent: 'coder' });
    await logger.flush();

    const content = await readFile(logger.getFilePath(), 'utf8');
    const parsed = JSON.parse(content.trim()) as LogRecord;
    expect(parsed).toMatchObject({
      timestamp: '2026-12-29T18:30:45.123Z',
      sessionId: '2026-12-29T18-30-45-123Z',
      event: 'session_start',
      activeAgent: 'coder',
    });
  });

  it('preserves strict ordering across rapid sequential log calls', async () => {
    const logsDir = await createTempDir();
    let tick = 0;
    const logger = new JsonlExecutionLogger({
      logsDir,
      sessionId: 'order-check',
      now: () => new Date(1_700_000_000_000 + tick++ * 10),
    });

    for (let i = 0; i < 20; i += 1) {
      logger.log('tick', { index: i });
    }
    await logger.flush();

    const lines = (await readFile(logger.getFilePath(), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as LogRecord);

    expect(lines).toHaveLength(20);
    expect(lines.map((entry) => entry['index'])).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
  });

  it('prevents payload from overriding core envelope fields', async () => {
    const logsDir = await createTempDir();
    const logger = new JsonlExecutionLogger({
      logsDir,
      sessionId: 'real-session',
      now: () => new Date('2026-12-29T18:00:00.000Z'),
    });

    logger.log('prompt', {
      event: 'spoofed',
      sessionId: 'spoofed',
      timestamp: 'spoofed',
      prompt: 'hello',
    });
    await logger.flush();

    const parsed = JSON.parse(
      (await readFile(logger.getFilePath(), 'utf8')).trim(),
    ) as LogRecord;
    expect(parsed.event).toBe('prompt');
    expect(parsed.sessionId).toBe('real-session');
    expect(parsed.timestamp).toBe('2026-12-29T18:00:00.000Z');
    expect(parsed['prompt']).toBe('hello');
  });
});

describe('NoopExecutionLogger', () => {
  it('accepts log calls and flushes cleanly without errors', async () => {
    const logger = new NoopExecutionLogger();
    logger.log('prompt', { prompt: 'ignored' });
    await expect(logger.flush()).resolves.toBeUndefined();
  });
});
