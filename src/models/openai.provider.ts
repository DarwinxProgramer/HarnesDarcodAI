import type {
  Message,
  ModelConfig,
  ModelProvider,
  ModelResponse,
  TokenUsage,
  ToolCall,
  ToolDefinition,
} from '../core/types.js';
import { ModelProviderError, toJsonSchema } from './provider.interface.js';

export interface OpenAIProviderOptions {
  name?: string;
  apiKey?: string;
  apiKeyEnvVar?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  allowEmptyApiKey?: boolean;
  extraHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export interface OllamaProviderOptions {
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface NvidiaNimProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface OpenRouterProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  appName?: string;
  siteUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface OpenAIToolCallPayload {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAIMessagePayload {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAIToolCallPayload[];
  tool_call_id?: string;
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: {
    message?: string;
    code?: string;
  };
}

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434/v1';
const DEFAULT_OLLAMA_MODEL = 'llama3.2';
const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_OPENROUTER_MODEL = 'openrouter/free';
const DEFAULT_TIMEOUT_MS = 30_000;

function trimTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

function toOpenAIMessages(messages: readonly Message[]): OpenAIMessagePayload[] {
  return messages.map((msg): OpenAIMessagePayload => {
    if (msg.role === 'system' || msg.role === 'user') {
      return {
        role: msg.role,
        content: msg.content,
      };
    }

    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content: msg.content,
      };
    }

    const payload: OpenAIMessagePayload = {
      role: 'assistant',
      content: msg.content.length > 0 ? msg.content : null,
    };

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      payload.tool_calls = msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: {
          name: tc.name,
          arguments: JSON.stringify(tc.arguments),
        },
      }));
    }

    return payload;
  });
}

function classifyHttpError(
  provider: string,
  status: number,
  bodyText: string,
): ModelProviderError {
  let message = bodyText;
  let errorCode: string | undefined;

  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string; code?: string } };
    if (parsed.error?.message) {
      message = parsed.error.message;
    }
    errorCode = parsed.error?.code;
  } catch {
    // Keep raw body text when response is not JSON.
  }

  const normalizedMessage = message.trim() || `HTTP ${status}`;

  if (status === 401 || status === 403) {
    return new ModelProviderError(provider, 'auth', normalizedMessage, {
      statusCode: status,
      retryable: false,
    });
  }

  if (status === 429) {
    const isQuota = errorCode === 'insufficient_quota' || /quota/i.test(normalizedMessage);
    return new ModelProviderError(
      provider,
      isQuota ? 'quota_exceeded' : 'rate_limit',
      normalizedMessage,
      {
        statusCode: status,
        retryable: !isQuota,
      },
    );
  }

  if (status === 400 || status === 404 || status === 422) {
    return new ModelProviderError(provider, 'invalid_request', normalizedMessage, {
      statusCode: status,
      retryable: false,
    });
  }

  if (status >= 500) {
    return new ModelProviderError(provider, 'network', normalizedMessage, {
      statusCode: status,
      retryable: true,
    });
  }

  return new ModelProviderError(provider, 'unknown', normalizedMessage, {
    statusCode: status,
    retryable: false,
  });
}

function parseToolCalls(
  provider: string,
  rawCalls: Array<{
    id?: string;
    function?: {
      name?: string;
      arguments?: string;
    };
  }>,
): ToolCall[] {
  return rawCalls.map((call, index) => {
    const name = call.function?.name;
    if (!name || name.trim().length === 0) {
      throw new ModelProviderError(
        provider,
        'invalid_response',
        `Tool call at index ${index} is missing function name.`,
      );
    }

    const rawArgs = call.function?.arguments ?? '{}';
    let parsedArgs: unknown;
    try {
      parsedArgs = JSON.parse(rawArgs);
    } catch (error) {
      throw new ModelProviderError(
        provider,
        'invalid_response',
        `Malformed JSON arguments for tool "${name}": ${rawArgs}`,
        { cause: error },
      );
    }

    if (typeof parsedArgs !== 'object' || parsedArgs === null || Array.isArray(parsedArgs)) {
      throw new ModelProviderError(
        provider,
        'invalid_response',
        `Arguments for tool "${name}" must be a JSON object.`,
      );
    }

    return {
      id: call.id && call.id.trim().length > 0 ? call.id : `call_${index + 1}`,
      name,
      arguments: parsedArgs as Record<string, unknown>,
    };
  });
}

export class OpenAIProvider implements ModelProvider {
  public readonly name: string;
  private readonly apiKey?: string;
  private readonly apiKeyEnvVar: string;
  private readonly defaultModel: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly allowEmptyApiKey: boolean;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAIProviderOptions = {}) {
    this.name = options.name ?? 'openai';
    this.apiKeyEnvVar = options.apiKeyEnvVar ?? 'OPENAI_API_KEY';
    this.apiKey = options.apiKey ?? process.env['OPENAI_API_KEY'];
    this.defaultModel = options.model ?? process.env['OPENAI_MODEL'] ?? DEFAULT_OPENAI_MODEL;
    this.baseUrl = trimTrailingSlash(
      options.baseUrl ?? process.env['OPENAI_BASE_URL'] ?? DEFAULT_OPENAI_BASE_URL,
    );
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.allowEmptyApiKey = options.allowEmptyApiKey ?? false;
    this.extraHeaders = options.extraHeaders ? { ...options.extraHeaders } : {};
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public static forOllama(options: OllamaProviderOptions = {}): OpenAIProvider {
    return new OpenAIProvider({
      name: 'ollama',
      apiKey: '',
      allowEmptyApiKey: true,
      baseUrl: options.baseUrl ?? process.env['OLLAMA_BASE_URL'] ?? DEFAULT_OLLAMA_BASE_URL,
      model: options.model ?? process.env['OLLAMA_MODEL'] ?? DEFAULT_OLLAMA_MODEL,
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
  }

  public static forNvidiaNim(options: NvidiaNimProviderOptions = {}): OpenAIProvider {
    return new OpenAIProvider({
      name: 'nvidia',
      apiKey: options.apiKey ?? process.env['NVIDIA_API_KEY'],
      apiKeyEnvVar: 'NVIDIA_API_KEY',
      baseUrl: options.baseUrl ?? process.env['NVIDIA_BASE_URL'] ?? DEFAULT_NVIDIA_BASE_URL,
      model: options.model ?? process.env['NVIDIA_MODEL'] ?? DEFAULT_NVIDIA_MODEL,
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
  }

  public static forOpenRouter(options: OpenRouterProviderOptions = {}): OpenAIProvider {
    return new OpenAIProvider({
      name: 'openrouter',
      apiKey: options.apiKey ?? process.env['OPENROUTER_API_KEY'],
      apiKeyEnvVar: 'OPENROUTER_API_KEY',
      baseUrl: options.baseUrl ?? process.env['OPENROUTER_BASE_URL'] ?? DEFAULT_OPENROUTER_BASE_URL,
      model: options.model ?? process.env['OPENROUTER_MODEL'] ?? DEFAULT_OPENROUTER_MODEL,
      extraHeaders: {
        'X-Title': options.appName ?? 'DARCODai',
        ...(options.siteUrl ? { 'HTTP-Referer': options.siteUrl } : {}),
      },
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
  }

  public async generate(
    messages: Message[],
    tools: ToolDefinition[],
    config?: ModelConfig,
  ): Promise<ModelResponse> {
    if (!this.allowEmptyApiKey && (!this.apiKey || this.apiKey.trim().length === 0)) {
      throw new ModelProviderError(
        this.name,
        'auth',
        `Missing API key for provider "${this.name}". Set ${this.apiKeyEnvVar} in your environment.`,
        { retryable: false },
      );
    }

    const body: Record<string, unknown> = {
      model: config?.model ?? this.defaultModel,
      messages: toOpenAIMessages(messages),
    };

    if (config?.temperature !== undefined) {
      body['temperature'] = config.temperature;
    }

    if (config?.maxTokens !== undefined) {
      body['max_tokens'] = config.maxTokens;
    }

    if (tools.length > 0) {
      body['tools'] = tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: toJsonSchema(tool.parametersSchema),
        },
      }));
    }

    const headers: Record<string, string> = {
      ...this.extraHeaders,
      'Content-Type': 'application/json',
    };

    if (this.apiKey && this.apiKey.trim().length > 0) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ModelProviderError(
          this.name,
          'timeout',
          `Request to "${this.name}" timed out after ${this.timeoutMs}ms.`,
          { retryable: true, cause: error },
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new ModelProviderError(
        this.name,
        'network',
        `Network error communicating with "${this.name}": ${message}`,
        { retryable: true, cause: error },
      );
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      const bodyText = await response.text();
      throw classifyHttpError(this.name, response.status, bodyText);
    }

    let data: OpenAIChatCompletionResponse;
    try {
      data = (await response.json()) as OpenAIChatCompletionResponse;
    } catch (error) {
      throw new ModelProviderError(
        this.name,
        'invalid_response',
        `Failed to parse JSON response from "${this.name}".`,
        { cause: error },
      );
    }

    const firstChoice = data.choices?.[0];
    if (!firstChoice?.message) {
      throw new ModelProviderError(
        this.name,
        'invalid_response',
        `Provider "${this.name}" returned no choices.`,
      );
    }

    const content = firstChoice.message.content ?? '';
    const rawToolCalls = firstChoice.message.tool_calls;
    const toolCalls =
      rawToolCalls && rawToolCalls.length > 0
        ? parseToolCalls(this.name, rawToolCalls)
        : undefined;

    const usage: TokenUsage | undefined = data.usage
      ? {
          ...(data.usage.prompt_tokens !== undefined
            ? { promptTokens: data.usage.prompt_tokens }
            : {}),
          ...(data.usage.completion_tokens !== undefined
            ? { completionTokens: data.usage.completion_tokens }
            : {}),
          ...(data.usage.total_tokens !== undefined
            ? { totalTokens: data.usage.total_tokens }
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
