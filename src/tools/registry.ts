import type { ZodType } from 'zod';
import type {
  ExecutionContext,
  ToolDefinition,
  ToolRegistryContract,
} from '../core/types.js';
import { createFilesystemTools } from './filesystem.tools.js';
import {
  formatApprovalPrompt,
  isSensitiveTool,
  SecurityViolationError,
  SENSITIVE_TOOL_NAMES,
} from './guardrails.js';
import { createRunCommandTool } from './shell.tools.js';

function isZodSchema(schema: unknown): schema is ZodType {
  return typeof schema === 'object' && schema !== null && ('_zod' in schema || '_def' in schema);
}

export class ToolRegistry implements ToolRegistryContract {
  private readonly tools = new Map<string, ToolDefinition>();

  public register(tool: ToolDefinition): void {
    const name = tool.name.trim();
    if (name.length === 0) {
      throw new Error('Tool name must be a non-empty string.');
    }
    if (this.tools.has(name)) {
      throw new Error(`Tool "${name}" is already registered.`);
    }
    if (SENSITIVE_TOOL_NAMES.has(name) && !tool.requiresApproval) {
      throw new Error(`Sensitive tool "${name}" must declare requiresApproval: true.`);
    }
    this.tools.set(name, tool);
  }

  public registerMany(tools: readonly ToolDefinition[]): this {
    for (const tool of tools) {
      this.register(tool);
    }
    return this;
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
      throw new Error(`Tool "${name}" is not allowed for agent "${context.activeAgent}".`);
    }

    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Unknown tool "${name}".`);
    }

    let validatedArgs: Record<string, unknown> = args;
    if (isZodSchema(tool.parametersSchema)) {
      const parsed = tool.parametersSchema.safeParse(args);
      if (!parsed.success) {
        const details = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
          .join('; ');
        throw new Error(`Invalid arguments for tool "${name}": ${details}`);
      }
      validatedArgs = parsed.data as Record<string, unknown>;
    }

    if (isSensitiveTool(tool)) {
      const prompt = formatApprovalPrompt(tool.name, validatedArgs);
      const approved = await context.requestApproval(prompt);
      if (!approved) {
        context.logger.log('approval_denied', {
          tool: tool.name,
          agent: context.activeAgent,
        });
        throw new SecurityViolationError(
          'approval_denied',
          `User denied execution of tool "${tool.name}".`,
        );
      }
    }

    return tool.execute(validatedArgs, context);
  }
}

export function createDefaultToolRegistry(options: { shellTimeoutMs?: number } = {}): ToolRegistry {
  return new ToolRegistry().registerMany([
    ...createFilesystemTools(),
    createRunCommandTool({ timeoutMs: options.shellTimeoutMs }),
  ]);
}
