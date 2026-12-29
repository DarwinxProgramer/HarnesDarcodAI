import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Message, ToolDefinition } from '../core/types.js';
import { createModelProvider, ModelProviderError } from './index.js';

const sampleTool: ToolDefinition = {
  name: 'ping_workspace',
  description: 'Returns a simple health-check message for the active workspace.',
  parametersSchema: z.object({
    label: z.string().optional(),
  }),
  requiresApproval: false,
  execute: async () => 'pong',
};

export async function runProviderCheck(
  providerName = 'mock',
  modelOverride?: string,
): Promise<void> {
  const provider = createModelProvider(
    providerName,
    modelOverride ? { model: modelOverride } : undefined,
  );

  const messages: Message[] = [
    {
      role: 'system',
      content: 'You are performing a connectivity smoke check for DARCODai.',
      timestamp: Date.now(),
    },
    {
      role: 'user',
      content: 'Reply with exactly: DARCODAI_OK',
      timestamp: Date.now(),
    },
  ];

  const startedAt = Date.now();
  const response = await provider.generate(
    messages,
    [sampleTool],
    modelOverride ? { model: modelOverride } : undefined,
  );
  const latencyMs = Date.now() - startedAt;

  console.log(`Provider: ${provider.name}`);
  if (modelOverride) {
    console.log(`Model:    ${modelOverride}`);
  }
  console.log(`Latency:  ${latencyMs} ms`);
  if (response.usage) {
    console.log(
      `Usage:    prompt=${response.usage.promptTokens ?? 'n/a'} completion=${response.usage.completionTokens ?? 'n/a'} total=${response.usage.totalTokens ?? 'n/a'}`,
    );
  }
  console.log(`Response: ${response.content || '(empty)'}`);
  if (response.toolCalls && response.toolCalls.length > 0) {
    console.log(`Tools:    ${JSON.stringify(response.toolCalls)}`);
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const providerArg = process.argv[2] ?? 'mock';
  const modelArg = process.argv[3];

  runProviderCheck(providerArg, modelArg).catch((error: unknown) => {
    if (error instanceof ModelProviderError) {
      const statusPart = error.statusCode !== undefined ? ` [HTTP ${error.statusCode}]` : '';
      console.error(
        `Model check failed (${error.provider}/${error.code}${statusPart}): ${error.message}`,
      );
    } else {
      console.error('Model check failed:', error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  });
}
