import type {
  Message,
  ModelConfig,
  ModelProvider,
  ModelResponse,
  ToolDefinition,
} from '../core/types.js';

export type MockStepHandler = (
  messages: Message[],
  tools: ToolDefinition[],
  config?: ModelConfig,
) => ModelResponse | Promise<ModelResponse>;

export type MockStep = ModelResponse | Error | MockStepHandler;

export interface MockProviderOptions {
  name?: string;
  steps?: MockStep[];
  defaultResponse?: ModelResponse;
}

export interface RecordedModelCall {
  messages: Message[];
  tools: ToolDefinition[];
  config?: ModelConfig;
}

function cloneMessage(message: Message): Message {
  return {
    ...message,
    ...(message.toolCalls
      ? {
          toolCalls: message.toolCalls.map((tc) => ({
            ...tc,
            arguments: { ...tc.arguments },
          })),
        }
      : {}),
  };
}

function cloneResponse(response: ModelResponse): ModelResponse {
  return {
    ...response,
    ...(response.toolCalls
      ? {
          toolCalls: response.toolCalls.map((tc) => ({
            ...tc,
            arguments: { ...tc.arguments },
          })),
        }
      : {}),
    ...(response.usage ? { usage: { ...response.usage } } : {}),
  };
}

export class MockProvider implements ModelProvider {
  public readonly name: string;
  public readonly recordedCalls: RecordedModelCall[] = [];
  private queue: MockStep[];
  private readonly defaultResponse: ModelResponse;

  constructor(options: MockProviderOptions = {}) {
    this.name = options.name ?? 'mock';
    this.queue = options.steps ? [...options.steps] : [];
    this.defaultResponse = options.defaultResponse ?? { content: 'Mock response.' };
  }

  public enqueue(step: MockStep): this {
    this.queue.push(step);
    return this;
  }

  public reset(): void {
    this.queue = [];
    this.recordedCalls.length = 0;
  }

  public async generate(
    messages: Message[],
    tools: ToolDefinition[],
    config?: ModelConfig,
  ): Promise<ModelResponse> {
    const messagesSnapshot = messages.map(cloneMessage);
    const toolsSnapshot = tools.map((tool) => ({ ...tool }));
    const configSnapshot = config ? { ...config } : undefined;

    this.recordedCalls.push({
      messages: messagesSnapshot,
      tools: toolsSnapshot,
      ...(configSnapshot !== undefined ? { config: configSnapshot } : {}),
    });

    const step = this.queue.shift();
    if (step === undefined) {
      return cloneResponse(this.defaultResponse);
    }

    if (step instanceof Error) {
      throw step;
    }

    if (typeof step === 'function') {
      const produced = await step(messagesSnapshot, toolsSnapshot, configSnapshot);
      return cloneResponse(produced);
    }

    return cloneResponse(step);
  }
}
