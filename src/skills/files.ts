import {
  lstatSync,
  realpathSync,
  readdirSync,
  openSync,
  fstatSync,
  readSync,
  closeSync,
} from 'node:fs';
import { join } from 'node:path';

export function directory(root: string, folder: 'skills' | 'agents') {
  const path = join(realpathSync(root), folder);
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path)
    throw Error('Directorio no autorizado');
  return path;
}

export function files(root: string, folder: 'skills' | 'agents', suffix: string) {
  return readdirSync(directory(root, folder))
    .filter((n) => n.endsWith(suffix))
    .sort();
}

function checked(root: string, folder: 'skills' | 'agents', name: string) {
  if (!/^[^.:/\\][^:/\\]*$/.test(name)) throw Error('Ruta inválida');
  const path = join(directory(root, folder), name);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536 || realpathSync(path) !== path)
    throw Error('Archivo inseguro o demasiado grande');
  return { stat, path };
}
export function revision(root: string, name: string) {
  const { path } = checked(root, 'skills', name);
  const { ino, mtimeNs, ctimeNs, size } = lstatSync(path, { bigint: true });
  return [ino, mtimeNs, ctimeNs, size].join('/');
}
export function read(root: string, folder: 'skills' | 'agents', name: string, limit = 65536) {
  const { stat, path } = checked(root, folder, name);
  const fd = openSync(path, 'r');
  try {
    const actual = fstatSync(fd);
    if (actual.ino !== stat.ino || actual.dev !== stat.dev || actual.size !== stat.size)
      throw Error('Archivo cambiado');
    const buffer = Buffer.alloc(Math.min(limit, stat.size));
    let count = 0;
    while (count < buffer.length) {
      const length = Math.min(buffer.length - count, limit === 8192 ? 64 : 65536);
      const bytes = readSync(fd, buffer, count, length, null);
      if (!bytes) break;
      count += bytes;
      if (limit === 8192) {
        const prefix = buffer.toString('utf8', 0, count);
        if (/\r?\n---\r?\n\s*\S/.test(prefix)) return prefix;
      }
    }
    if (count !== buffer.length) throw Error('Lectura incompleta');
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}
