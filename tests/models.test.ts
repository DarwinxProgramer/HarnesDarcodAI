import type { GenerateContentResponse } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Message, ToolDefinition } from '../src/core/types.js';
import { GeminiProvider, type GeminiModelsClient } from '../src/models/gemini.provider.js';
import {
  createModelProvider,
  findModelPreset,
  formatModelCatalog,
} from '../src/models/index.js';
import { MockProvider } from '../src/models/mock.provider.js';
import { OpenAIProvider } from '../src/models/openai.provider.js';
import {
  ModelProviderError,
  resolveToolName,
  toJsonSchema,
} from '../src/models/provider.interface.js';

const sampleTool: ToolDefinition = {
  name: 'read_file',
  description: 'Reads a file inside the workspace.',
  parametersSchema: z.object({
    path: z.string(),
    maxLines: z.number().int().optional(),
    options: z
      .object({
        encoding: z.string(),
      })
      .optional(),
    tags: z.array(z.string()).optional(),
  }),
  requiresApproval: false,
  execute: async () => 'file-content',
};

function makeMessage(partial: Omit<Message, 'timestamp'>): Message {
  return { ...partial, timestamp: 1_700_000_000_000 };
}

describe('provider.interface helpers', () => {
  it('converts a Zod object schema into JSON Schema without $schema', () => {
    const schema = toJsonSchema(sampleTool.parametersSchema);

    expect(schema).not.toHaveProperty('$schema');
    expect(schema['type']).toBe('object');
    expect(schema['properties']).toMatchObject({
      path: { type: 'string' },
      maxLines: { type: 'integer' },
      options: {
        type: 'object',
        properties: {
          encoding: { type: 'string' },
        },
        required: ['encoding'],
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
      },
    });
    expect(schema['required']).toEqual(['path']);
  });

  it('normalizes a plain JSON Schema object', () => {
    const plain = toJsonSchema({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    });

    expect(plain).not.toHaveProperty('$schema');
    expect(plain).toEqual({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    });
  });

  it('resolves tool names from explicit toolName or prior assistant toolCalls', () => {
    const messages: Message[] = [
      makeMessage({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } }],
      }),
      makeMessage({ role: 'tool', content: 'ok', toolCallId: 'c1' }),
      makeMessage({ role: 'tool', content: 'ok', toolCallId: 'c2', toolName: 'list_directory' }),
      makeMessage({ role: 'tool', content: 'ok', toolCallId: 'missing' }),
    ];

    expect(resolveToolName(messages, 1, messages[1]!)).toBe('read_file');
    expect(resolveToolName(messages, 2, messages[2]!)).toBe('list_directory');
    expect(resolveToolName(messages, 3, messages[3]!)).toBe('unknown_tool');
  });
});

describe('MockProvider', () => {
  it('replays scripted responses, tool calls, dynamic handlers, and isolates snapshots', async () => {
    const mock = new MockProvider({
      steps: [
        {
          content: '',
          toolCalls: [{ id: 'tc-1', name: 'read_file', arguments: { path: 'README.md' } }],
        },
        async (messages) => ({
          content: `Received ${messages.length} messages`,
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        }),
      ],
      defaultResponse: { content: 'fallback' },
    });

    const messages: Message[] = [makeMessage({ role: 'user', content: 'hello' })];
    const first = await mock.generate(messages, [sampleTool], { model: 'mock-1' });
    messages.push(makeMessage({ role: 'assistant', content: 'mutated' }));

    const second = await mock.generate(messages, [sampleTool]);
    const third = await mock.generate(messages, []);

    expect(first.toolCalls?.[0]?.name).toBe('read_file');
    expect(second.content).toBe('Received 2 messages');
    expect(second.usage?.totalTokens).toBe(15);
    expect(third.content).toBe('fallback');
    expect(mock.recordedCalls[0]?.messages).toHaveLength(1);
    expect(mock.recordedCalls[0]?.config?.model).toBe('mock-1');
  });

  it('throws enqueued errors', async () => {
    const mock = new MockProvider();
    mock.enqueue(new ModelProviderError('mock', 'rate_limit', 'Too many requests', { statusCode: 429, retryable: true }));

    await expect(mock.generate([], [])).rejects.toMatchObject({
      name: 'ModelProviderError',
      code: 'rate_limit',
      statusCode: 429,
      retryable: true,
    });
  });
});

describe('OpenAIProvider', () => {
  it('parses text completions and usage metadata', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'All good.' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        }),
        { status: 200 },
      ),
    );

    const provider = new OpenAIProvider({
      apiKey: 'test-key',
      model: 'gpt-4o-mini',
      fetchImpl: fetchMock,
    });

    const result = await provider.generate(
      [
        makeMessage({ role: 'system', content: 'Be concise.' }),
        makeMessage({ role: 'user', content: 'Ping' }),
      ],
      [],
      { temperature: 0.2 },
    );

    expect(result).toEqual({
      content: 'All good.',
      usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 },
    });

    const [, init] = fetchMock.mock.calls[0]!;
    const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(sentBody['model']).toBe('gpt-4o-mini');
    expect(sentBody['temperature']).toBe(0.2);
    expect(sentBody).not.toHaveProperty('tools');
  });

  it('parses tool calls and supports Ollama factory without API key', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_abc',
                    function: { name: 'read_file', arguments: '{"path":"src/core/types.ts"}' },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const ollama = OpenAIProvider.forOllama({ fetchImpl: fetchMock });
    const result = await ollama.generate(
      [makeMessage({ role: 'user', content: 'Read types' })],
      [sampleTool],
    );

    expect(ollama.name).toBe('ollama');
    expect(result.content).toBe('');
    expect(result.toolCalls).toEqual([
      { id: 'call_abc', name: 'read_file', arguments: { path: 'src/core/types.ts' } },
    ]);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/chat/completions');
    expect(init?.headers).not.toHaveProperty('Authorization');
  });

  it('throws auth error when OpenAI API key is missing', async () => {
    const provider = new OpenAIProvider({ apiKey: '', fetchImpl: vi.fn<typeof fetch>() });
    await expect(provider.generate([], [])).rejects.toMatchObject({
      code: 'auth',
      retryable: false,
    });
  });

  it('classifies HTTP 429, 401, and 500 errors accurately', async () => {
    const makeProvider = (status: number, body: string) =>
      new OpenAIProvider({
        apiKey: 'test-key',
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status })),
      });

    await expect(
      makeProvider(429, JSON.stringify({ error: { message: 'Rate limit hit' } })).generate([], []),
    ).rejects.toMatchObject({ code: 'rate_limit', statusCode: 429, retryable: true });

    await expect(
      makeProvider(401, JSON.stringify({ error: { message: 'Invalid key' } })).generate([], []),
    ).rejects.toMatchObject({ code: 'auth', statusCode: 401, retryable: false });

    await expect(
      makeProvider(500, 'Internal error').generate([], []),
    ).rejects.toMatchObject({ code: 'network', statusCode: 500, retryable: true });
  });

  it('throws invalid_response when tool call arguments are malformed JSON', async () => {
    const provider = new OpenAIProvider({
      apiKey: 'test-key',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{bad json' } }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    });

    await expect(provider.generate([], [])).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});

describe('GeminiProvider', () => {
  it('extracts systemInstruction, groups tool responses, and normalizes functionCalls and usage', async () => {
    const generateContent = vi.fn<GeminiModelsClient['generateContent']>().mockResolvedValue({
      text: 'Checking file.',
      functionCalls: [{ name: 'read_file', args: { path: 'package.json' } }],
      usageMetadata: {
        promptTokenCount: 20,
        candidatesTokenCount: 8,
        totalTokenCount: 28,
      },
    } as unknown as GenerateContentResponse);

    const provider = new GeminiProvider({
      model: 'gemini-2.5-flash',
      client: { generateContent },
    });

    const messages: Message[] = [
      makeMessage({ role: 'system', content: 'System rule 1' }),
      makeMessage({ role: 'user', content: 'Inspect repo' }),
      makeMessage({
        role: 'assistant',
        content: 'Calling tools',
        toolCalls: [
          { id: 't1', name: 'read_file', arguments: { path: 'a.ts' } },
          { id: 't2', name: 'list_directory', arguments: { path: '.' } },
        ],
      }),
      makeMessage({ role: 'tool', content: 'content A', toolCallId: 't1' }),
      makeMessage({ role: 'tool', content: 'dir listing', toolCallId: 't2' }),
    ];

    const result = await provider.generate(messages, [sampleTool]);

    expect(result).toEqual({
      content: 'Checking file.',
      toolCalls: [
        { id: 'gemini_call_1', name: 'read_file', arguments: { path: 'package.json' } },
      ],
      usage: { promptTokens: 20, completionTokens: 8, totalTokens: 28 },
    });

    const sentParams = generateContent.mock.calls[0]![0];
    expect(sentParams.model).toBe('gemini-2.5-flash');
    expect(sentParams.config?.systemInstruction).toBe('System rule 1');
    expect(sentParams.config?.tools).toBeDefined();

    const contents = sentParams.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    expect(contents).toHaveLength(3);
    expect(contents[2]?.role).toBe('user');
    expect(contents[2]?.parts).toEqual([
      {
        functionResponse: {
          id: 't1',
          name: 'read_file',
          response: { result: 'content A' },
        },
      },
      {
        functionResponse: {
          id: 't2',
          name: 'list_directory',
          response: { result: 'dir listing' },
        },
      },
    ]);
  });

  it('classifies Gemini SDK errors into ModelProviderError', async () => {
    const provider = new GeminiProvider({
      client: {
        generateContent: vi.fn().mockRejectedValue(
          Object.assign(new Error('RESOURCE_EXHAUSTED: rate limit'), { status: 429 }),
        ),
      },
    });

    await expect(provider.generate([makeMessage({ role: 'user', content: 'hi' })], [])).rejects.toMatchObject({
      name: 'ModelProviderError',
      provider: 'gemini',
      code: 'rate_limit',
      statusCode: 429,
      retryable: true,
    });
  });

  it('throws auth error when neither client nor API key is configured', async () => {
    const provider = new GeminiProvider({ apiKey: '' });
    await expect(provider.generate([], [])).rejects.toMatchObject({
      code: 'auth',
      retryable: false,
    });
  });
});

describe('OpenAIProvider free-tier factories', () => {
  it('configures NVIDIA NIM endpoint, default model, Bearer header, and env-specific missing key error', async () => {
    vi.stubEnv('NVIDIA_MODEL', '');
    delete process.env['NVIDIA_MODEL'];
    try {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'DARCODAI_OK' } }],
          }),
          { status: 200 },
        ),
      );

      const nvidia = OpenAIProvider.forNvidiaNim({
        apiKey: 'nvapi-test-key',
        fetchImpl: fetchMock,
      });

      const result = await nvidia.generate([makeMessage({ role: 'user', content: 'ping' })], []);
      expect(nvidia.name).toBe('nvidia');
      expect(result.content).toBe('DARCODAI_OK');

      const [url, init] = fetchMock.mock.calls[0]!;
      const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(String(url)).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
      expect(sentBody['model']).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
      expect((init?.headers as Record<string, string>)['Authorization']).toBe('Bearer nvapi-test-key');

      const missingKey = OpenAIProvider.forNvidiaNim({ apiKey: '', fetchImpl: fetchMock });
      await expect(missingKey.generate([], [])).rejects.toThrow('NVIDIA_API_KEY');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('configures OpenRouter endpoint, attribution headers, and env-specific missing key error', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'DARCODAI_OK' } }],
        }),
        { status: 200 },
      ),
    );

    const openrouter = OpenAIProvider.forOpenRouter({
      apiKey: 'sk-or-test-key',
      siteUrl: 'https://github.com/DarwinxProgramer/HarnesDarcodAI',
      fetchImpl: fetchMock,
    });

    const result = await openrouter.generate([makeMessage({ role: 'user', content: 'ping' })], []);
    expect(openrouter.name).toBe('openrouter');
    expect(result.content).toBe('DARCODAI_OK');

    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Record<string, string>;
    expect(String(url)).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(headers['Authorization']).toBe('Bearer sk-or-test-key');
    expect(headers['X-Title']).toBe('DARCODai');
    expect(headers['HTTP-Referer']).toBe('https://github.com/DarwinxProgramer/HarnesDarcodAI');

    const missingKey = OpenAIProvider.forOpenRouter({ apiKey: '', fetchImpl: fetchMock });
    await expect(missingKey.generate([], [])).rejects.toThrow('OPENROUTER_API_KEY');
  });
});

describe('createModelProvider', () => {
  it('resolves all supported provider names case-insensitively', () => {
    expect(createModelProvider('mock').name).toBe('mock');
    expect(createModelProvider('GEMINI').name).toBe('gemini');
    expect(createModelProvider('openai').name).toBe('openai');
    expect(createModelProvider('Ollama').name).toBe('ollama');
    expect(createModelProvider('nvidia').name).toBe('nvidia');
    expect(createModelProvider('nvidia-nim').name).toBe('nvidia');
    expect(createModelProvider('OpenRouter').name).toBe('openrouter');
  });

  it('throws ModelProviderError with invalid_request for unknown providers', () => {
    expect(() => createModelProvider('unknown-llm')).toThrow(ModelProviderError);
    try {
      createModelProvider('unknown-llm');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'invalid_request',
        provider: 'unknown-llm',
      });
    }
  });
});

describe('free model catalog', () => {
  it('finds presets case-insensitively and returns undefined for unknown aliases', () => {
    expect(findModelPreset('NEMOTRON-SUPER')).toMatchObject({
      provider: 'nvidia',
      model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    });
    expect(findModelPreset('nemotron-ultra')).toMatchObject({
      provider: 'openrouter',
      model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    });
    expect(findModelPreset('does-not-exist')).toBeUndefined();
  });

  it('formats catalog with key status without leaking secret values', () => {
    const output = formatModelCatalog({
      NVIDIA_API_KEY: 'nvapi-super-secret',
      OPENROUTER_API_KEY: '',
    });

    expect(output).toContain('nemotron-super · nvidia (configurado)');
    expect(output).toContain('gemma-31b · openrouter (sin clave)');
    expect(output).not.toContain('nvapi-super-secret');
  });
});
