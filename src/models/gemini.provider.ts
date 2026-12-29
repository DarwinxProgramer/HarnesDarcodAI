import {
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import type {
  Message,
  ModelConfig,
  ModelProvider,
  ModelResponse,
  TokenUsage,
  ToolCall,
  ToolDefinition,
} from '../core/types.js';
import {
  ModelProviderError,
  resolveToolName,
  toJsonSchema,
} from './provider.interface.js';

export interface GeminiModelsClient {
  generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>;
}

export interface GeminiProviderOptions {
  apiKey?: string;
  model?: string;
  client?: GeminiModelsClient;
}

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

function translateMessages(messages: readonly Message[]): {
  systemInstruction?: string;
  contents: Content[];
} {
  const systemParts: string[] = [];
  const contents: Content[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (!message) {
      continue;
    }

    if (message.role === 'system') {
      if (message.content.trim().length > 0) {
        systemParts.push(message.content);
      }
      continue;
    }

    if (message.role === 'user') {
      contents.push({
        role: 'user',
        parts: [{ text: message.content }],
      });
      continue;
    }

    if (message.role === 'assistant') {
      const parts: Part[] = [];
      if (message.content.length > 0) {
        parts.push({ text: message.content });
      }
      if (message.toolCalls) {
        for (const call of message.toolCalls) {
          parts.push({
            functionCall: {
              id: call.id,
              name: call.name,
              args: call.arguments,
            },
          });
        }
      }
      contents.push({
        role: 'model',
        parts: parts.length > 0 ? parts : [{ text: '' }],
      });
      continue;
    }

    // Group consecutive tool messages into a single user Content turn with functionResponse parts.
    const toolParts: Part[] = [];
    let j = i;
    while (j < messages.length) {
      const current = messages[j];
      if (!current || current.role !== 'tool') {
        break;
      }
      toolParts.push({
        functionResponse: {
          ...(current.toolCallId ? { id: current.toolCallId } : {}),
          name: resolveToolName(messages, j, current),
          response: { result: current.content },
        },
      });
      j += 1;
    }
    contents.push({
      role: 'user',
      parts: toolParts,
    });
    i = j - 1;
  }

  return {
    ...(systemParts.length > 0 ? { systemInstruction: systemParts.join('\n\n') } : {}),
    contents,
  };
}

function classifyGeminiError(error: unknown): ModelProviderError {
  if (error instanceof ModelProviderError) {
    return error;
  }

  const message = error instanceof Error ? error.message : String(error);
  const statusMatch =
    typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : undefined;
  const statusCode =
    statusMatch !== undefined && Number.isFinite(statusMatch) ? statusMatch : undefined;

  if (statusCode === 401 || statusCode === 403 || /api key|unauthorized|permission/i.test(message)) {
    return new ModelProviderError('gemini', 'auth', message, {
      statusCode,
      retryable: false,
      cause: error,
    });
  }

  if (statusCode === 429 || /rate limit|resource_exhausted/i.test(message)) {
    const isQuota = /quota/i.test(message);
    return new ModelProviderError(
      'gemini',
      isQuota ? 'quota_exceeded' : 'rate_limit',
      message,
      {
        statusCode,
        retryable: !isQuota,
        cause: error,
      },
    );
  }

  if (statusCode === 400 || statusCode === 404) {
    return new ModelProviderError('gemini', 'invalid_request', message, {
      statusCode,
      retryable: false,
      cause: error,
    });
  }

  if (/timeout|timed out|abort/i.test(message)) {
    return new ModelProviderError('gemini', 'timeout', message, {
      statusCode,
      retryable: true,
      cause: error,
    });
  }

  if ((statusCode !== undefined && statusCode >= 500) || /network|fetch failed|econn/i.test(message)) {
    return new ModelProviderError('gemini', 'network', message, {
      statusCode,
      retryable: true,
      cause: error,
    });
  }

  return new ModelProviderError('gemini', 'unknown', message, {
    statusCode,
    retryable: false,
    cause: error,
  });
}

export class GeminiProvider implements ModelProvider {
  public readonly name = 'gemini';
  private readonly apiKey?: string;
  private readonly defaultModel: string;
  private client?: GeminiModelsClient;

  constructor(options: GeminiProviderOptions = {}) {
    this.apiKey = options.apiKey ?? process.env['GEMINI_API_KEY'];
    this.defaultModel = options.model ?? process.env['GEMINI_MODEL'] ?? DEFAULT_GEMINI_MODEL;
    this.client = options.client;
  }

  private getClient(): GeminiModelsClient {
    if (this.client) {
      return this.client;
    }

    if (!this.apiKey || this.apiKey.trim().length === 0) {
      throw new ModelProviderError(
        this.name,
        'auth',
        'Missing API key for provider "gemini". Set GEMINI_API_KEY in your environment.',
        { retryable: false },
      );
    }

    const ai = new GoogleGenAI({ apiKey: this.apiKey });
    this.client = ai.models;
    return this.client;
  }

  public async generate(
    messages: Message[],
    tools: ToolDefinition[],
    config?: ModelConfig,
  ): Promise<ModelResponse> {
    const client = this.getClient();
    const { systemInstruction, contents } = translateMessages(messages);

    const functionDeclarations: FunctionDeclaration[] = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parametersJsonSchema: toJsonSchema(tool.parametersSchema),
    }));

    const params: GenerateContentParameters = {
      model: config?.model ?? this.defaultModel,
      contents,
      config: {
        ...(systemInstruction ? { systemInstruction } : {}),
        ...(config?.temperature !== undefined ? { temperature: config.temperature } : {}),
        ...(config?.maxTokens !== undefined ? { maxOutputTokens: config.maxTokens } : {}),
        ...(functionDeclarations.length > 0
          ? { tools: [{ functionDeclarations }] }
          : {}),
      },
    };

    let response: GenerateContentResponse;
    try {
      response = await client.generateContent(params);
    } catch (error) {
      throw classifyGeminiError(error);
    }

    const content = response.text ?? '';
    const rawFunctionCalls = response.functionCalls;
    const toolCalls: ToolCall[] | undefined =
      rawFunctionCalls && rawFunctionCalls.length > 0
        ? rawFunctionCalls.map((call, index) => ({
            id:
              call.id && call.id.trim().length > 0
                ? call.id
                : `gemini_call_${index + 1}`,
            name: call.name ?? 'unknown_tool',
            arguments: call.args ? { ...call.args } : {},
          }))
        : undefined;

    const usageMeta = response.usageMetadata;
    const usage: TokenUsage | undefined = usageMeta
      ? {
          ...(usageMeta.promptTokenCount !== undefined
            ? { promptTokens: usageMeta.promptTokenCount }
            : {}),
          ...(usageMeta.candidatesTokenCount !== undefined
            ? { completionTokens: usageMeta.candidatesTokenCount }
            : {}),
          ...(usageMeta.totalTokenCount !== undefined
            ? { totalTokens: usageMeta.totalTokenCount }
            : {}),
        }
      : undefined;

    return {
      content,
      ...(toolCalls ? { toolCalls } : {}),
      ...(usage ? { usage } : {}),
    };
  }
}
