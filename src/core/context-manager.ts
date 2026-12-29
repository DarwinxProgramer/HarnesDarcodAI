import type { Message } from './types.js';

export interface ContextManagerOptions {
  maxTokens?: number;
  charsPerToken?: number;
  systemPrompt?: string;
  skillsCatalog?: string;
  securityRules?: string;
}

export interface CompactionResult {
  compacted: boolean;
  droppedMessages: number;
  estimatedTokens: number;
}

export type MessageInput = Omit<Message, 'timestamp'> & {
  timestamp?: number;
};

const DEFAULT_MAX_TOKENS = 8000;
const DEFAULT_CHARS_PER_TOKEN = 4;
const PER_MESSAGE_TOKEN_OVERHEAD = 4;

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

function segmentIntoAtomicBlocks(messages: readonly Message[]): Message[][] {
  const blocks: Message[][] = [];
  let i = 0;

  while (i < messages.length) {
    const current = messages[i];
    if (!current) {
      i += 1;
      continue;
    }

    if (current.role === 'assistant' && current.toolCalls && current.toolCalls.length > 0) {
      const block: Message[] = [current];
      let j = i + 1;
      while (j < messages.length) {
        const next = messages[j];
        if (!next || next.role !== 'tool') {
          break;
        }
        block.push(next);
        j += 1;
      }
      blocks.push(block);
      i = j;
      continue;
    }

    blocks.push([current]);
    i += 1;
  }

  return blocks;
}

export class ContextManager {
  private maxTokens: number;
  private readonly charsPerToken: number;
  private systemPrompt: string;
  private skillsCatalog: string;
  private securityRules: string;
  private systemTimestamp: number;
  private history: Message[] = [];

  constructor(options: ContextManagerOptions = {}) {
    this.maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
    this.charsPerToken = options.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN;
    this.systemPrompt = options.systemPrompt ?? '';
    this.skillsCatalog = options.skillsCatalog ?? '';
    this.securityRules = options.securityRules ?? '';
    this.systemTimestamp = Date.now();
  }

  public setSystemPrompt(prompt: string): void {
    this.systemPrompt = prompt;
    this.systemTimestamp = Date.now();
  }

  public setSkillsCatalog(catalog: string): void {
    this.skillsCatalog = catalog;
    this.systemTimestamp = Date.now();
  }

  public setSecurityRules(rules: string): void {
    this.securityRules = rules;
    this.systemTimestamp = Date.now();
  }

  public setMaxTokens(maxTokens: number): void {
    this.maxTokens = Math.max(1, maxTokens);
  }

  public getMaxTokens(): number {
    return this.maxTokens;
  }

  public composeSystemPrompt(): string {
    const sections: string[] = [];

    if (this.systemPrompt.trim().length > 0) {
      sections.push(this.systemPrompt.trim());
    }

    if (this.skillsCatalog.trim().length > 0) {
      sections.push(`## Available Skills\n${this.skillsCatalog.trim()}`);
    }

    if (this.securityRules.trim().length > 0) {
      sections.push(`## Security Rules\n${this.securityRules.trim()}`);
    }

    return sections.join('\n\n');
  }

  public addMessage(input: MessageInput): Message {
    const message: Message = cloneMessage({
      ...input,
      timestamp: input.timestamp ?? Date.now(),
    });

    if (message.role === 'system') {
      this.systemPrompt = message.content;
      this.systemTimestamp = message.timestamp;
      return {
        role: 'system',
        content: this.composeSystemPrompt(),
        timestamp: this.systemTimestamp,
      };
    }

    this.history.push(message);
    return cloneMessage(message);
  }

  public getHistory(): Message[] {
    return this.history.map(cloneMessage);
  }

  public getMessages(): Message[] {
    const composedSystem = this.composeSystemPrompt();
    const result: Message[] = [];

    if (composedSystem.length > 0) {
      result.push({
        role: 'system',
        content: composedSystem,
        timestamp: this.systemTimestamp,
      });
    }

    for (const message of this.history) {
      result.push(cloneMessage(message));
    }

    return result;
  }

  public clear(): void {
    this.history = [];
  }

  public estimateTokens(messages?: readonly Message[]): number {
    const target = messages ?? this.getMessages();
    let total = 0;

    for (const message of target) {
      let charCount = message.content.length;
      if (message.toolCalls && message.toolCalls.length > 0) {
        charCount += JSON.stringify(message.toolCalls).length;
      }
      if (message.toolCallId) {
        charCount += message.toolCallId.length;
      }
      if (message.toolName) {
        charCount += message.toolName.length;
      }
      total += Math.ceil(charCount / this.charsPerToken) + PER_MESSAGE_TOKEN_OVERHEAD;
    }

    return total;
  }

  public compactIfNeeded(): CompactionResult {
    let estimated = this.estimateTokens();
    if (estimated <= this.maxTokens) {
      return {
        compacted: false,
        droppedMessages: 0,
        estimatedTokens: estimated,
      };
    }

    const blocks = segmentIntoAtomicBlocks(this.history);
    if (blocks.length <= 1) {
      return {
        compacted: false,
        droppedMessages: 0,
        estimatedTokens: estimated,
      };
    }

    let protectedStartIndex = blocks.length - 1;
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const block = blocks[i];
      if (block?.some((msg) => msg.role === 'user')) {
        protectedStartIndex = i;
        break;
      }
    }

    let droppedMessages = 0;
    let firstKeptBlock = 0;

    while (estimated > this.maxTokens && firstKeptBlock < protectedStartIndex) {
      const droppedBlock = blocks[firstKeptBlock];
      droppedMessages += droppedBlock?.length ?? 0;
      firstKeptBlock += 1;
      const remainingHistory = blocks.slice(firstKeptBlock).flat();
      this.history = remainingHistory;
      estimated = this.estimateTokens();
    }

    return {
      compacted: droppedMessages > 0,
      droppedMessages,
      estimatedTokens: estimated,
    };
  }
}
