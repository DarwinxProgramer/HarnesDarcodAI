export * from './provider.interface.js';
export * from './mock.provider.js';
export * from './openai.provider.js';
export * from './gemini.provider.js';
export * from './catalog.js';

import type { ModelProvider } from '../core/types.js';
import { GeminiProvider } from './gemini.provider.js';
import { MockProvider } from './mock.provider.js';
import { OpenAIProvider } from './openai.provider.js';
import { ModelProviderError } from './provider.interface.js';

export const SUPPORTED_PROVIDERS = [
  'mock',
  'gemini',
  'openai',
  'ollama',
  'nvidia',
  'openrouter',
] as const;

export type SupportedProviderName = (typeof SUPPORTED_PROVIDERS)[number];

export interface CreateModelProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function createModelProvider(
  providerName: string,
  options: CreateModelProviderOptions = {},
): ModelProvider {
  const normalized = providerName.trim().toLowerCase();

  switch (normalized) {
    case 'mock':
      return new MockProvider();
    case 'gemini':
      return new GeminiProvider({
        apiKey: options.apiKey,
        model: options.model,
      });
    case 'openai':
      return new OpenAIProvider(options);
    case 'ollama':
      return OpenAIProvider.forOllama(options);
    case 'nvidia':
    case 'nvidia-nim':
      return OpenAIProvider.forNvidiaNim(options);
    case 'openrouter':
      return OpenAIProvider.forOpenRouter(options);
    default:
      throw new ModelProviderError(
        providerName,
        'invalid_request',
        `Unsupported model provider "${providerName}". Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}.`,
      );
  }
}
