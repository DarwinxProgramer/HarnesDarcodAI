import { describe, expect, it } from 'vitest';
import { ContextManager } from '../src/core/context-manager.js';

describe('ContextManager', () => {
  it('composes system prompt dynamically with skills catalog and security rules', () => {
    const context = new ContextManager({
      systemPrompt: 'You are the DARCODai coding agent.',
      skillsCatalog: '- code-review: Audit code quality.',
      securityRules: 'Never leave the workspace root.',
    });

    const messages = context.getMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain('You are the DARCODai coding agent.');
    expect(messages[0]?.content).toContain('## Available Skills\n- code-review: Audit code quality.');
    expect(messages[0]?.content).toContain('## Security Rules\nNever leave the workspace root.');

    context.setSkillsCatalog('- git-commit: Follow Conventional Commits.');
    expect(context.getMessages()[0]?.content).toContain('git-commit');
    expect(context.getMessages()[0]?.content).not.toContain('code-review');
  });

  it('stores messages with copy isolation, updates system prompt without duplicating, and clears history', () => {
    const context = new ContextManager({ systemPrompt: 'Initial' });

    const added = context.addMessage({ role: 'user', content: 'Hello' });
    added.content = 'Mutated externally';

    const returned = context.getMessages();
    expect(returned).toHaveLength(2);
    expect(returned[1]?.content).toBe('Hello');

    returned[1]!.content = 'Mutated again';
    expect(context.getHistory()[0]?.content).toBe('Hello');

    context.addMessage({ role: 'system', content: 'Updated base prompt' });
    expect(context.getMessages().filter((m) => m.role === 'system')).toHaveLength(1);
    expect(context.getMessages()[0]?.content).toBe('Updated base prompt');

    context.clear();
    expect(context.getHistory()).toHaveLength(0);
    expect(context.getMessages()).toHaveLength(1);
    expect(context.getMessages()[0]?.role).toBe('system');
  });

  it('includes toolCalls payload when estimating tokens', () => {
    const context = new ContextManager({ charsPerToken: 4 });
    const withoutCalls = context.estimateTokens([
      { role: 'assistant', content: 'ok', timestamp: 1 },
    ]);
    const withCalls = context.estimateTokens([
      {
        role: 'assistant',
        content: 'ok',
        toolCalls: [{ id: 'tc-1', name: 'read_file', arguments: { path: 'src/core/types.ts' } }],
        timestamp: 1,
      },
    ]);

    expect(withCalls).toBeGreaterThan(withoutCalls);
  });

  it('drops assistant(toolCalls) + tool[] blocks atomically and preserves system prompt and latest user turn', () => {
    const context = new ContextManager({
      systemPrompt: 'System',
      maxTokens: 90,
      charsPerToken: 4,
    });

    context.addMessage({ role: 'user', content: 'First request that will be pruned.' });
    context.addMessage({
      role: 'assistant',
      content: 'Calling tools now.',
      toolCalls: [
        { id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } },
        { id: 'c2', name: 'read_file', arguments: { path: 'b.ts' } },
      ],
    });
    context.addMessage({ role: 'tool', content: 'A'.repeat(200), toolCallId: 'c1', toolName: 'read_file' });
    context.addMessage({ role: 'tool', content: 'B'.repeat(200), toolCallId: 'c2', toolName: 'read_file' });
    context.addMessage({ role: 'assistant', content: 'Summary of first request.' });
    context.addMessage({ role: 'user', content: 'Latest user question.' });
    context.addMessage({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c3', name: 'list_directory', arguments: { path: '.' } }],
    });
    context.addMessage({ role: 'tool', content: 'src/', toolCallId: 'c3', toolName: 'list_directory' });

    const result = context.compactIfNeeded();
    expect(result.compacted).toBe(true);
    expect(result.droppedMessages).toBeGreaterThanOrEqual(4);

    const remaining = context.getMessages();
    expect(remaining[0]?.role).toBe('system');
    expect(remaining.some((m) => m.role === 'user' && m.content === 'Latest user question.')).toBe(true);

    // Ensure no orphaned tool messages exist without their preceding assistant(toolCalls).
    for (let i = 0; i < remaining.length; i += 1) {
      const msg = remaining[i]!;
      if (msg.role === 'tool') {
        const hasOwner = remaining
          .slice(0, i)
          .some((prev) => prev.role === 'assistant' && prev.toolCalls?.some((tc) => tc.id === msg.toolCallId));
        expect(hasOwner).toBe(true);
      }
    }
  });

  it('does not loop infinitely or delete the latest turn when system + latest turn exceed maxTokens', () => {
    const context = new ContextManager({
      systemPrompt: 'S'.repeat(400),
      maxTokens: 20,
      charsPerToken: 4,
    });

    context.addMessage({ role: 'user', content: 'Important latest prompt' });
    const result = context.compactIfNeeded();

    expect(result.compacted).toBe(false);
    expect(result.droppedMessages).toBe(0);
    expect(context.getHistory()).toHaveLength(1);
    expect(context.getHistory()[0]?.content).toBe('Important latest prompt');
  });
});
