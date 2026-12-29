import { z } from 'zod';
import type { Message, ToolParameterSchema } from '../core/types.js';

export type {
  ModelConfig,
  ModelProvider,
  ModelResponse,
  TokenUsage,
} from '../core/types.js';

export type ModelProviderErrorCode =
  | 'auth'
  | 'rate_limit'
  | 'quota_exceeded'
  | 'timeout'
  | 'network'
  | 'invalid_request'
  | 'invalid_response'
  | 'unknown';

export interface ModelProviderErrorOptions {
  statusCode?: number;
  retryable?: boolean;
  cause?: unknown;
}

export class ModelProviderError extends Error {
  public readonly provider: string;
  public readonly code: ModelProviderErrorCode;
  public readonly statusCode?: number;
  public readonly retryable: boolean;

  constructor(
    provider: string,
    code: ModelProviderErrorCode,
    message: string,
    options: ModelProviderErrorOptions = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ModelProviderError';
    this.provider = provider;
    this.code = code;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable ?? false;
  }
}

function isZodSchema(schema: unknown): schema is z.ZodType {
  if (typeof schema !== 'object' || schema === null) {
    return false;
  }
  return '_zod' in schema || '_def' in schema;
}

function stripSchemaMeta(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = schema;
  if (rest['type'] === undefined) {
    return {
      type: 'object',
      properties: {},
      ...rest,
    };
  }
  return rest;
}

export function toJsonSchema(schema: ToolParameterSchema): Record<string, unknown> {
  if (isZodSchema(schema)) {
    const converted = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
    return stripSchemaMeta(converted);
  }
  return stripSchemaMeta({ ...schema });
}

export function resolveToolName(
  messages: readonly Message[],
  currentIndex: number,
  toolMessage: Message,
): string {
  if (toolMessage.toolName && toolMessage.toolName.trim().length > 0) {
    return toolMessage.toolName;
  }

  if (toolMessage.toolCallId) {
    for (let i = currentIndex - 1; i >= 0; i -= 1) {
      const candidate = messages[i];
      if (!candidate || candidate.role !== 'assistant' || !candidate.toolCalls) {
        continue;
      }
      const match = candidate.toolCalls.find((tc) => tc.id === toolMessage.toolCallId);
      if (match) {
        return match.name;
      }
    }
  }

  return 'unknown_tool';
}
