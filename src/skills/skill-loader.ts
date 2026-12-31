import { parseDocument } from 'yaml';
import { z } from 'zod';
import type { SkillDocument, SkillMetadata } from '../core/types.js';
import { files, read, revision } from './files.js';

export const identifier = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u);
const metadata = z.strictObject({
  name: identifier,
  description: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/^[^\x00-\x1f]+$/),
  tags: z
    .array(z.string().trim().min(1).max(48))
    .max(20)
    .refine(
      (tags) => new Set(tags.map((t) => t.normalize('NFKC').toLowerCase())).size === tags.length,
    )
    .optional(),
});

function parse(text: string) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match || match[0].length > 4096) throw Error('Frontmatter inválido');
  const doc = parseDocument(match[1]!, { schema: 'core', logLevel: 'silent' });
  if (doc.errors.length || doc.warnings.length) throw Error('YAML inválido');
  const info = metadata.parse(doc.toJS({ maxAliasCount: 0 }));
  const content = text.slice(match[0].length);
  if (!content.trim()) throw Error('Skill vacía o introducción demasiado larga');
  return { info, content };
}

export class SkillLoader {
  private catalog = new Map<string, SkillMetadata>();
  private versions = new Map<string, string>();
  private snapshots = new Map<string, string>();
  constructor(
    readonly root: string,
    private readonly pinned = false,
  ) {
    this.reload();
  }

  reload() {
    const next = new Map<string, SkillMetadata>();
    const versions = new Map<string, string>();
    const names = new Set<string>();
    for (const filePath of files(this.root, 'skills', '.md')) {
      let info;
      try {
        const version = revision(this.root, filePath);
        info = parse(read(this.root, 'skills', filePath, 8192)).info;
        if (version !== revision(this.root, filePath)) throw Error('Cambio concurrente');
        versions.set(info.name, version);
      } catch {
        throw Error('Skill inválida: ' + filePath);
      }
      const key = info.name.normalize('NFKC').toLowerCase();
      if (names.has(key)) throw Error('Skill duplicada: ' + filePath);
      names.add(key);
      next.set(info.name, { ...info, filePath });
    }
    this.catalog = next;
    this.versions = versions;
    this.snapshots.clear();
  }

  search(query = '') {
    return structuredClone(
      [...this.catalog.values()].filter((s) =>
        [s.name, s.description, ...(s.tags ?? [])].some((v) =>
          v.toLowerCase().includes(query.toLowerCase()),
        ),
      ),
    );
  }

  has(name: string) {
    return this.catalog.has(name);
  }

  state(name: string) {
    const entry = this.catalog.get(name);
    if (!entry) return 'no disponible';
    try {
      if (!this.pinned || revision(this.root, entry.filePath) === this.versions.get(name))
        return 'disponible';
      return this.snapshots.has(name) ? 'no disponible · copia anterior' : 'no disponible';
    } catch {
      this.snapshots.delete(name);
      return 'no disponible';
    }
  }
  preview(name: string) {
    if (this.state(name) === 'disponible') return this.load(name).content;
    const prior = this.snapshots.get(name);
    return prior
      ? 'Skill no disponible · copia anterior solo para consulta. Use /reload.\n' + prior
      : 'Skill no disponible · revise el archivo y use /reload';
  }
  getSkillsCatalog(showUnavailable = false) {
    return this.search()
      .flatMap((s) =>
        this.state(s.name) === 'disponible'
          ? ['- ' + s.name + ' — ' + s.description]
          : showUnavailable
            ? ['- ' + s.name + ' · ' + this.state(s.name)]
            : [],
      )
      .join('\n');
  }

  load(name: string): SkillDocument {
    const entry = this.catalog.get(name);
    if (!entry) throw Error('Skill desconocida');
    if (this.state(name) !== 'disponible') throw Error('Skill no disponible · /reload');
    const { info, content } = parse(read(this.root, 'skills', entry.filePath));
    if (JSON.stringify({ ...info, filePath: entry.filePath }) !== JSON.stringify(entry))
      throw Error('Recargue el catálogo');
    if (this.pinned) {
      if (this.state(name) !== 'disponible') throw Error('Skill modificada');
      this.snapshots.delete(name);
      this.snapshots.set(name, content);
      if (this.snapshots.size > 16) this.snapshots.delete(this.snapshots.keys().next().value!);
    }
    return { ...info, filePath: entry.filePath, content };
  }
}
