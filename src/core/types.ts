import type { ZodType } from 'zod';

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface Message {
  role: MessageRole;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  timestamp: number;
}

export interface ExecutionLogger {
  log(event: string, payload: Record<string, unknown>): void;
  flush(): Promise<void>;
}

export interface ExecutionContext {
  workspaceRoot: string;
  activeAgent: string;
  requestApproval: (actionDescription: string) => Promise<boolean>;
  logger: ExecutionLogger;
}

export type ToolParameterSchema = ZodType | Record<string, unknown>;

export interface ToolDefinition {
  name: string;
  description: string;
  parametersSchema: ToolParameterSchema;
  requiresApproval: boolean;
  execute: (args: Record<string, unknown>, context: ExecutionContext) => Promise<string>;
}

export interface ToolRegistryContract {
  register(tool: ToolDefinition): void;
  get(name: string): ToolDefinition | undefined;
  getToolDefinitions(allowedTools?: readonly string[]): ToolDefinition[];
  execute(
    name: string,
    args: Record<string, unknown>,
    context: ExecutionContext,
    allowedTools?: readonly string[],
  ): Promise<string>;
}

export interface ModelConfig {
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ModelResponse {
  content: string;
  toolCalls?: ToolCall[];
  usage?: TokenUsage;
}

export interface ModelProvider {
  name: string;
  generate(
    messages: Message[],
    tools: ToolDefinition[],
    config?: ModelConfig,
  ): Promise<ModelResponse>;
}

export interface SkillMetadata {
  name: string;
  description: string;
  tags?: string[];
  filePath: string;
}

export interface SkillDocument extends SkillMetadata {
  content: string;
}

export interface AgentConfig {
  id: string;
  name: string;
  description: string;
  modelProvider: string;
  modelName: string;
  systemPrompt: string;
  allowedTools: string[];
  defaultSkills: string[];
  maxIterations: number;
}
