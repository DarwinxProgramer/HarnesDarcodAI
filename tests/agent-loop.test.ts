import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ITERATIONS_CAP,
  runAgentLoop,
} from '../src/core/agent-loop.js';
import { ContextManager } from '../src/core/context-manager.js';
import {
  JsonlExecutionLogger,
  NoopExecutionLogger,
  type LogRecord,
} from '../src/core/logger.js';
import type {
  ExecutionContext,
  ToolDefinition,
  ToolRegistryContract,
} from '../src/core/types.js';
import { MockProvider } from '../src/models/mock.provider.js';
import { ModelProviderError } from '../src/models/provider.interface.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'darcodai-loop-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

class FakeToolRegistry implements ToolRegistryContract {
  private readonly tools = new Map<string, ToolDefinition>();

  public register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  public get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  public getToolDefinitions(allowedTools?: readonly string[]): ToolDefinition[] {
    const all = Array.from(this.tools.values());
    if (allowedTools === undefined) {
      return all;
    }
    return all.filter((tool) => allowedTools.includes(tool.name));
  }

  public async execute(
    name: string,
    args: Record<string, unknown>,
    context: ExecutionContext,
    allowedTools?: readonly string[],
  ): Promise<string> {
    if (allowedTools !== undefined && !allowedTools.includes(name)) {
      throw new Error(`Tool "${name}" is not allowed.`);
    }
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Unknown tool "${name}".`);
    }
    return tool.execute(args, context);
  }
}

function makeContext(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    workspaceRoot: process.cwd(),
    activeAgent: 'coder',
    requestApproval: async () => true,
    logger: new NoopExecutionLogger(),
    ...overrides,
  };
}

describe('runAgentLoop', () => {
  it('completes directly in 1 iteration when no tool calls are returned', async () => {
    const provider = new MockProvider({
      steps: [{ content: 'Done without tools.' }],
    });
    const registry = new FakeToolRegistry();
    const context = new ContextManager({ systemPrompt: 'You are helpful.' });

    const result = await runAgentLoop({
      prompt: 'Say hi',
      contextManager: context,
      provider,
      toolRegistry: registry,
      executionContext: makeContext(),
    });

    expect(result).toEqual({
      finalResponse: 'Done without tools.',
      iterations: 1,
      stopReason: 'completed',
      toolCallsExecuted: 0,
    });
    expect(context.getMessages()).toHaveLength(3);
  });

  it('executes multi-step tool calls and feeds tool observations back to the model', async () => {
    const readFileExecute = vi.fn(async (args: Record<string, unknown>) => `contents of ${String(args['path'])}`);
    const registry = new FakeToolRegistry();
    registry.register({
      name: 'read_file',
      description: 'Reads a file.',
      parametersSchema: { type: 'object', properties: { path: { type: 'string' } } },
      requiresApproval: false,
      execute: readFileExecute,
    });

    const provider = new MockProvider({
      steps: [
        {
          content: 'Reading README first.',
          toolCalls: [{ id: 'tc-1', name: 'read_file', arguments: { path: 'README.md' } }],
        },
        {
          content: 'Now checking types.',
          toolCalls: [{ id: 'tc-2', name: 'read_file', arguments: { path: 'src/core/types.ts' } }],
        },
        {
          content: 'Finished reviewing both files.',
        },
      ],
    });

    const result = await runAgentLoop({
      prompt: 'Review key files',
      contextManager: new ContextManager({ systemPrompt: 'Reviewer' }),
      provider,
      toolRegistry: registry,
      executionContext: makeContext({ activeAgent: 'reviewer' }),
    });

    expect(result).toEqual({
      finalResponse: 'Finished reviewing both files.',
      iterations: 3,
      stopReason: 'completed',
      toolCallsExecuted: 2,
    });
    expect(readFileExecute).toHaveBeenCalledTimes(2);

    const secondCallMessages = provider.recordedCalls[1]!.messages;
    const toolMessage = secondCallMessages.find((m) => m.role === 'tool' && m.toolCallId === 'tc-1');
    expect(toolMessage).toMatchObject({
      role: 'tool',
      toolCallId: 'tc-1',
      toolName: 'read_file',
      content: 'contents of README.md',
    });
  });

  it('stops at maxIterations and enforces the immutable MAX_ITERATIONS_CAP of 10', async () => {
    const registry = new FakeToolRegistry();
    registry.register({
      name: 'ping',
      description: 'Ping tool.',
      parametersSchema: { type: 'object', properties: {} },
      requiresApproval: false,
      execute: async () => 'pong',
    });

    const infiniteToolLoop = new MockProvider({
      defaultResponse: {
        content: '',
        toolCalls: [{ id: 'loop', name: 'ping', arguments: {} }],
      },
    });

    const bounded = await runAgentLoop({
      prompt: 'Loop with limit 3',
      contextManager: new ContextManager(),
      provider: infiniteToolLoop,
      toolRegistry: registry,
      executionContext: makeContext(),
      maxIterations: 3,
    });

    expect(bounded.stopReason).toBe('max_iterations');
    expect(bounded.iterations).toBe(3);
    expect(bounded.toolCallsExecuted).toBe(3);

    const cappedProvider = new MockProvider({
      defaultResponse: {
        content: '',
        toolCalls: [{ id: 'loop', name: 'ping', arguments: {} }],
      },
    });

    const capped = await runAgentLoop({
      prompt: 'Try exceeding cap',
      contextManager: new ContextManager(),
      provider: cappedProvider,
      toolRegistry: registry,
      executionContext: makeContext(),
      maxIterations: 25,
    });

    expect(MAX_ITERATIONS_CAP).toBe(10);
    expect(capped.stopReason).toBe('max_iterations');
    expect(capped.iterations).toBe(10);
    expect(capped.toolCallsExecuted).toBe(10);
  });

  it('blocks unauthorized tools when outside allowedTools whitelist', async () => {
    const shellExecute = vi.fn(async () => 'should never run');
    const registry = new FakeToolRegistry();
    registry.register({
      name: 'read_file',
      description: 'Reads a file.',
      parametersSchema: { type: 'object', properties: {} },
      requiresApproval: false,
      execute: async () => 'safe',
    });
    registry.register({
      name: 'run_command',
      description: 'Runs shell command.',
      parametersSchema: { type: 'object', properties: {} },
      requiresApproval: true,
      execute: shellExecute,
    });

    const provider = new MockProvider({
      steps: [
        {
          content: '',
          toolCalls: [{ id: 'denied-1', name: 'run_command', arguments: { command: 'rm -rf /' } }],
        },
        {
          content: 'Understood, I do not have shell access.',
        },
      ],
    });

    const result = await runAgentLoop({
      prompt: 'Audit repo',
      contextManager: new ContextManager(),
      provider,
      toolRegistry: registry,
      executionContext: makeContext({ activeAgent: 'architect' }),
      allowedTools: ['read_file'],
    });

    expect(shellExecute).not.toHaveBeenCalled();
    expect(provider.recordedCalls[0]!.tools.map((t) => t.name)).toEqual(['read_file']);
    expect(result.stopReason).toBe('completed');
    expect(result.toolCallsExecuted).toBe(0);

    const secondCallMessages = provider.recordedCalls[1]!.messages;
    const denialMessage = secondCallMessages.find((m) => m.toolCallId === 'denied-1');
    expect(denialMessage?.content).toContain('not allowed for agent "architect"');
  });

  it('feeds tool execution errors back to the model without crashing the loop', async () => {
    const registry = new FakeToolRegistry();
    registry.register({
      name: 'read_file',
      description: 'Reads a file.',
      parametersSchema: { type: 'object', properties: {} },
      requiresApproval: false,
      execute: async () => {
        throw new Error('Security violation: path escapes workspace root');
      },
    });

    const provider = new MockProvider({
      steps: [
        {
          content: '',
          toolCalls: [{ id: 'err-1', name: 'read_file', arguments: { path: '../../etc/passwd' } }],
        },
        {
          content: 'I cannot access files outside the workspace.',
        },
      ],
    });

    const result = await runAgentLoop({
      prompt: 'Read /etc/passwd',
      contextManager: new ContextManager(),
      provider,
      toolRegistry: registry,
      executionContext: makeContext(),
    });

    expect(result.stopReason).toBe('completed');
    expect(result.toolCallsExecuted).toBe(1);
    const observation = provider.recordedCalls[1]!.messages.find((m) => m.toolCallId === 'err-1');
    expect(observation?.content).toContain('Security violation: path escapes workspace root');
  });

  it('handles provider errors gracefully without throwing an unhandled rejection', async () => {
    const provider = new MockProvider({
      steps: [
        new ModelProviderError('mock', 'rate_limit', 'Quota exceeded temporarily', {
          statusCode: 429,
          retryable: true,
        }),
      ],
    });

    const result = await runAgentLoop({
      prompt: 'Generate plan',
      contextManager: new ContextManager(),
      provider,
      toolRegistry: new FakeToolRegistry(),
      executionContext: makeContext(),
    });

    expect(result.stopReason).toBe('provider_error');
    expect(result.iterations).toBe(1);
    expect(result.error).toBe('Quota exceeded temporarily');
    expect(result.finalResponse).toContain('Model provider error (mock)');
  });

  it('records the full end-to-end execution trace into a JSONL session file', async () => {
    const logsDir = await createTempDir();
    const logger = new JsonlExecutionLogger({ logsDir, sessionId: 'integration-run' });
    const registry = new FakeToolRegistry();
    registry.register({
      name: 'list_directory',
      description: 'Lists files.',
      parametersSchema: { type: 'object', properties: {} },
      requiresApproval: false,
      execute: async () => 'src/\npackage.json',
    });

    const provider = new MockProvider({
      steps: [
        {
          content: '',
          toolCalls: [{ id: 'it-1', name: 'list_directory', arguments: { path: '.' } }],
          usage: { promptTokens: 10, completionTokens: 6, totalTokens: 16 },
        },
        {
          content: 'Found src/ and package.json.',
          usage: { promptTokens: 20, completionTokens: 8, totalTokens: 28 },
        },
      ],
    });

    const result = await runAgentLoop({
      prompt: 'Inspect project root',
      contextManager: new ContextManager({ systemPrompt: 'Orchestrator' }),
      provider,
      toolRegistry: registry,
      executionContext: makeContext({ activeAgent: 'orchestrator', logger }),
    });

    expect(result.stopReason).toBe('completed');

    const raw = await readFile(logger.getFilePath(), 'utf8');
    const events = raw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as LogRecord);

    const eventNames = events.map((entry) => entry.event);
    expect(eventNames).toEqual([
      'prompt',
      'model_request',
      'model_response',
      'tool_call',
      'tool_result',
      'model_request',
      'model_response',
      'finish',
    ]);
  });
});
