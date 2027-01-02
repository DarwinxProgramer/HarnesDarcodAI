import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, stat, unlink, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ToolDefinition } from '../core/types.js';
import { resolveSafePath } from './guardrails.js';

export const MAX_READ_CHARS = 64_000;
export const MAX_LIST_ENTRIES = 200;
export const MAX_SEARCH_FILE_BYTES = 1_048_576;

const IGNORED_DIRS = new Set<string>(['node_modules', '.git', 'dist', 'logs', 'coverage']);
const LIST_IGNORED_DIRS = new Set<string>(['node_modules', '.git']);

export const readFileSchema = z.object({
  path: z.string().trim().min(1),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

export const writeFileSchema = z.object({
  path: z.string().trim().min(1),
  content: z.string(),
});

export const listDirectorySchema = z.object({
  path: z.string().trim().default('.'),
  recursive: z.boolean().default(false),
  maxDepth: z.number().int().min(1).max(5).default(2),
});

export const searchFilesSchema = z.object({
  query: z.string().min(1),
  path: z.string().trim().default('.'),
  caseSensitive: z.boolean().default(false),
  maxResults: z.number().int().min(1).max(100).default(50),
});

function toPosixRelative(workspaceRoot: string, absolutePath: string): string {
  const rel = path.relative(path.resolve(workspaceRoot), absolutePath);
  return rel.split(path.sep).join('/') || '.';
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}\n... [truncated after ${maxChars} characters]`;
}

export function createReadFileTool(): ToolDefinition {
  return {
    name: 'read_file',
    description: 'Reads a UTF-8 text file inside the workspace, optionally sliced by line range.',
    parametersSchema: readFileSchema,
    requiresApproval: false,
    async execute(args, context) {
      const parsed = readFileSchema.parse(args);
      const safePath = resolveSafePath(parsed.path, context.workspaceRoot);

      const fileStat = await stat(safePath);
      if (!fileStat.isFile()) {
        throw new Error(`Target "${parsed.path}" is not a regular file.`);
      }

      if (
        parsed.startLine !== undefined &&
        parsed.endLine !== undefined &&
        parsed.startLine > parsed.endLine
      ) {
        throw new Error('Invalid line range: startLine cannot be greater than endLine.');
      }

      const raw = await readFile(safePath, 'utf8');
      if (parsed.startLine === undefined && parsed.endLine === undefined) {
        return truncateText(raw, MAX_READ_CHARS);
      }

      const lines = raw.split(/\r?\n/);
      const startIndex = (parsed.startLine ?? 1) - 1;
      const endIndex = parsed.endLine ?? lines.length;
      const sliced = lines.slice(startIndex, endIndex).join('\n');
      return truncateText(sliced, MAX_READ_CHARS);
    },
  };
}

export function createWriteFileTool(): ToolDefinition {
  return {
    name: 'write_file',
    description: 'Atomically writes UTF-8 content to a file inside the workspace.',
    parametersSchema: writeFileSchema,
    requiresApproval: true,
    async execute(args, context) {
      const parsed = writeFileSchema.parse(args);
      const safePath = resolveSafePath(parsed.path, context.workspaceRoot);
      const parentDir = path.dirname(safePath);

      await mkdir(parentDir, { recursive: true });
      const tmpPath = `${safePath}.${randomUUID()}.tmp`;
      const byteLength = Buffer.byteLength(parsed.content, 'utf8');

      try {
        await writeFile(tmpPath, parsed.content, 'utf8');
        await rename(tmpPath, safePath);
      } catch (error) {
        await unlink(tmpPath).catch(() => undefined);
        throw error;
      }

      const relPath = toPosixRelative(context.workspaceRoot, safePath);
      return `Wrote ${byteLength} bytes to ${relPath}`;
    },
  };
}

export function createListDirectoryTool(): ToolDefinition {
  return {
    name: 'list_directory',
    description: 'Lists files and directories inside the workspace, excluding node_modules and .git.',
    parametersSchema: listDirectorySchema,
    requiresApproval: false,
    async execute(args, context) {
      const parsed = listDirectorySchema.parse(args);
      const safeDir = resolveSafePath(parsed.path, context.workspaceRoot);

      const dirStat = await stat(safeDir);
      if (!dirStat.isDirectory()) {
        throw new Error(`Target "${parsed.path}" is not a directory.`);
      }

      const results: string[] = [];
      let truncated = false;

      async function walk(currentDir: string, depth: number, prefix: string): Promise<void> {
        if (truncated) {
          return;
        }
        const entries = await readdir(currentDir, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));

        for (const entry of entries) {
          if (results.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            return;
          }

          const displayPath = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            results.push(`[dir] ${displayPath}/`);
            if (parsed.recursive && depth < parsed.maxDepth && !LIST_IGNORED_DIRS.has(entry.name)) {
              await walk(path.join(currentDir, entry.name), depth + 1, displayPath);
            }
          } else {
            results.push(`[file] ${displayPath}`);
          }
        }
      }

      await walk(safeDir, 1, '');

      if (results.length === 0) {
        return '(empty directory)';
      }

      if (truncated) {
        results.push(`... [truncated after ${MAX_LIST_ENTRIES} entries]`);
      }

      return results.join('\n');
    },
  };
}

export function createSearchFilesTool(): ToolDefinition {
  return {
    name: 'search_files',
    description: 'Recursively searches UTF-8 text files inside the workspace for a query string.',
    parametersSchema: searchFilesSchema,
    requiresApproval: false,
    async execute(args, context) {
      const parsed = searchFilesSchema.parse(args);
      const safeRoot = resolveSafePath(parsed.path, context.workspaceRoot);
      const rootStat = await stat(safeRoot);
      const needle = parsed.caseSensitive ? parsed.query : parsed.query.toLowerCase();
      const matches: string[] = [];

      async function searchSingleFile(filePath: string): Promise<void> {
        if (matches.length >= parsed.maxResults) {
          return;
        }
        const info = await stat(filePath);
        if (!info.isFile() || info.size > MAX_SEARCH_FILE_BYTES) {
          return;
        }
        const buffer = await readFile(filePath);
        if (buffer.includes(0)) {
          return;
        }

        const relPath = toPosixRelative(context.workspaceRoot, filePath);
        const lines = buffer.toString('utf8').split(/\r?\n/);

        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i] ?? '';
          const haystack = parsed.caseSensitive ? line : line.toLowerCase();
          if (haystack.includes(needle)) {
            matches.push(`${relPath}:${i + 1}: ${line.trim()}`);
            if (matches.length >= parsed.maxResults) {
              return;
            }
          }
        }
      }

      async function walk(currentDir: string): Promise<void> {
        if (matches.length >= parsed.maxResults) {
          return;
        }
        const entries = await readdir(currentDir, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));

        for (const entry of entries) {
          if (matches.length >= parsed.maxResults) {
            return;
          }
          const fullPath = path.join(currentDir, entry.name);
          if (entry.isDirectory()) {
            if (!IGNORED_DIRS.has(entry.name)) {
              await walk(fullPath);
            }
          } else if (entry.isFile()) {
            await searchSingleFile(fullPath);
          }
        }
      }

      if (rootStat.isFile()) {
        await searchSingleFile(safeRoot);
      } else if (rootStat.isDirectory()) {
        await walk(safeRoot);
      } else {
        throw new Error(`Target "${parsed.path}" is neither a file nor a directory.`);
      }

      if (matches.length === 0) {
        return `No matches found for "${parsed.query}".`;
      }

      return matches.join('\n');
    },
  };
}

export function createFilesystemTools(): ToolDefinition[] {
  return [
    createReadFileTool(),
    createWriteFileTool(),
    createListDirectoryTool(),
    createSearchFilesTool(),
  ];
}
