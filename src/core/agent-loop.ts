import { ModelProviderError } from '../models/provider.interface.js';
import type { ContextManager } from './context-manager.js';
import type {
  ExecutionContext,
  ModelConfig,
  ModelProvider,
  ToolRegistryContract,
} from './types.js';

export const MAX_ITERATIONS_CAP = 10;

export type AgentLoopStopReason = 'completed' | 'max_iterations' | 'provider_error';

export interface AgentLoopOptions {
  prompt: string;
  contextManager: ContextManager;
  provider: ModelProvider;
  toolRegistry: ToolRegistryContract;
  executionContext: ExecutionContext;
  maxIterations?: number;
  allowedTools?: readonly string[];
  modelConfig?: ModelConfig;
}

export interface AgentLoopResult {
  finalResponse: string;
  iterations: number;
  stopReason: AgentLoopStopReason;
  toolCallsExecuted: number;
  error?: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export async function runAgentLoop(options: AgentLoopOptions): Promise<AgentLoopResult> {
  const {
    prompt,
    contextManager,
    provider,
    toolRegistry,
    executionContext,
    allowedTools,
    modelConfig,
  } = options;

  const logger = executionContext.logger;
  const effectiveMaxIterations = Math.max(
    1,
    Math.min(options.maxIterations ?? MAX_ITERATIONS_CAP, MAX_ITERATIONS_CAP),
  );

  contextManager.addMessage({ role: 'user', content: prompt });
  logger.log('prompt', {
    activeAgent: executionContext.activeAgent,
    prompt,
    maxIterations: effectiveMaxIterations,
  });

  let toolCallsExecuted = 0;

  for (let iteration = 1; iteration <= effectiveMaxIterations; iteration += 1) {
    const compaction = contextManager.compactIfNeeded();
    if (compaction.compacted) {
      logger.log('context_compacted', {
        iteration,
        droppedMessages: compaction.droppedMessages,
        estimatedTokens: compaction.estimatedTokens,
      });
    }

    const availableTools = toolRegistry.getToolDefinitions(allowedTools);
    logger.log('model_request', {
      iteration,
      provider: provider.name,
      toolCount: availableTools.length,
      ...(modelConfig?.model ? { model: modelConfig.model } : {}),
    });

    const generateStart = Date.now();
    let response;
    try {
      response = await provider.generate(
        contextManager.getMessages(),
        availableTools,
        modelConfig,
      );
    } catch (error) {
      const durationMs = Date.now() - generateStart;
      const message = getErrorMessage(error);
      const code = error instanceof ModelProviderError ? error.code : 'unknown';

      logger.log('error', {
        phase: 'model_generate',
        iteration,
        provider: provider.name,
        code,
        message,
        durationMs,
      });
      await logger.flush();

      return {
        finalResponse: `Model provider error (${provider.name}): ${message}`,
        iterations: iteration,
        stopReason: 'provider_error',
        toolCallsExecuted,
        error: message,
      };
    }

    const modelDurationMs = Date.now() - generateStart;
    const toolCalls = response.toolCalls ?? [];
    logger.log('model_response', {
      iteration,
      provider: provider.name,
      durationMs: modelDurationMs,
      toolCallCount: toolCalls.length,
      ...(response.usage ? { usage: response.usage } : {}),
    });

    if (toolCalls.length === 0) {
      contextManager.addMessage({
        role: 'assistant',
        content: response.content,
      });
      logger.log('finish', {
        iteration,
        iterations: iteration,
        toolCallsExecuted,
        stopReason: 'completed',
      });
      await logger.flush();

      return {
        finalResponse: response.content,
        iterations: iteration,
        stopReason: 'completed',
        toolCallsExecuted,
      };
    }

    contextManager.addMessage({
      role: 'assistant',
      content: response.content,
      toolCalls,
    });

    for (const toolCall of toolCalls) {
      if (allowedTools !== undefined && !allowedTools.includes(toolCall.name)) {
        logger.log('tool_denied', {
          iteration,
          toolCallId: toolCall.id,
          tool: toolCall.name,
          agent: executionContext.activeAgent,
        });
        contextManager.addMessage({
          role: 'tool',
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          content: `Error: Tool "${toolCall.name}" is not allowed for agent "${executionContext.activeAgent}".`,
        });
        continue;
      }

      logger.log('tool_call', {
        iteration,
        toolCallId: toolCall.id,
        tool: toolCall.name,
        arguments: toolCall.arguments,
      });

      const toolStart = Date.now();
      try {
        const result = await toolRegistry.execute(
          toolCall.name,
          toolCall.arguments,
          executionContext,
          allowedTools,
        );
        const durationMs = Date.now() - toolStart;
        logger.log('tool_result', {
          iteration,
          toolCallId: toolCall.id,
          tool: toolCall.name,
          success: true,
          durationMs,
        });
        contextManager.addMessage({
          role: 'tool',
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          content: result,
        });
      } catch (error) {
        const durationMs = Date.now() - toolStart;
        const errorMessage = getErrorMessage(error);
        logger.log('tool_result', {
          iteration,
          toolCallId: toolCall.id,
          tool: toolCall.name,
          success: false,
          durationMs,
          error: errorMessage,
        });
        contextManager.addMessage({
          role: 'tool',
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          content: `Error executing tool "${toolCall.name}": ${errorMessage}`,
        });
      }

      toolCallsExecuted += 1;
    }
  }

  logger.log('loop_limit', {
    maxIterations: effectiveMaxIterations,
    toolCallsExecuted,
  });
  await logger.flush();

  return {
    finalResponse: `Safety limit reached: stopped after ${effectiveMaxIterations} iterations without a final response.`,
    iterations: effectiveMaxIterations,
    stopReason: 'max_iterations',
    toolCallsExecuted,
  };
}
