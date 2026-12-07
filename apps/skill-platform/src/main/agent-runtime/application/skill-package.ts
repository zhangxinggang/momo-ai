import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DraftFileReview, ResourceFileEdit } from '@/shared/turn-resources';

export type PackageFiles = Record<string, string>; // base64, including original binary assets
const excluded = new Set(['node_modules', '__pycache__', '.git', '.venv']);
const encode = (text: string) => Buffer.from(text).toString('base64');

export function checkPackagePath(value: string) {
  if (
    typeof value !== 'string' ||
    value.length > 500 ||
    value
      .split('/')
      .some(
        (part) =>
          !part ||
          part.startsWith('.') ||
          excluded.has(part.toLowerCase()) ||
          /[. ]$|[<>:"\\|?*\x00-\x1f]/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
          ['__proto__', 'constructor', 'prototype'].includes(part),
      )
  )
    throw Error('技能文件路径无效');
}

export async function readPackage(root: string): Promise<PackageFiles> {
  const files: PackageFiles = Object.create(null);
  let bytes = 0,
    count = 0;
  async function walk(directory: string, prefix: string) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (excluded.has(entry.name.toLowerCase()) || entry.name.startsWith('.')) continue;
      const relative = prefix + entry.name;
      checkPackagePath(relative);
      const absolute = path.join(directory, entry.name);
      if (++count > 4096) throw Error('技能文件数量超过草稿限制');
      if (entry.isSymbolicLink()) throw Error('含链接的技能无法自动替换');
      if (entry.isDirectory()) await walk(absolute, relative + '/');
      if (entry.isFile()) {
        bytes += (await fs.stat(absolute)).size;
        if (bytes > 32 * 1024 * 1024) throw Error('技能包超过 32 MB');
        files[relative] = (await fs.readFile(absolute)).toString('base64');
      }
    }
  }
  await walk(root, '');
  return files;
}

export function packageRevision(files: PackageFiles) {
  return createHash('sha256')
    .update(JSON.stringify(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))))
    .digest('hex');
}

export function editPackage(base: PackageFiles, edits: ResourceFileEdit[]): PackageFiles {
  const files: PackageFiles = Object.assign(Object.create(null), base);
  const seen = new Set<string>();
  for (const edit of edits) {
    checkPackagePath(edit.path);
    if (seen.has(edit.path.toLowerCase())) throw Error('文件路径重复');
    seen.add(edit.path.toLowerCase());
    if (edit.content === null) delete files[edit.path];
    else if (typeof edit.content === 'string') files[edit.path] = encode(edit.content);
    else throw Error('无效文件正文');
  }
  const names = Object.keys(files).map((p) => p.toLowerCase());
  const paths = new Set(names);
  if (
    names.length !== paths.size ||
    names.some((p) =>
      p
        .split('/')
        .slice(0, -1)
        .some((_, i) =>
          paths.has(
            p
              .split('/')
              .slice(0, i + 1)
              .join('/'),
          ),
        ),
    )
  )
    throw Error('技能文件路径冲突');
  if (!files['SKILL.md'] || !Buffer.from(files['SKILL.md'], 'base64').toString().trim())
    throw Error('缺少 SKILL.md 正文');
  return files;
}

export function changedPaths(base: PackageFiles, next: PackageFiles) {
  return [...new Set([...Object.keys(base), ...Object.keys(next)])]
    .sort()
    .filter((p) => base[p] !== next[p]);
}

export function reviewFiles(base: PackageFiles, next: PackageFiles): DraftFileReview[] {
  const decode = (v?: string) => {
    if (v === undefined) return null;
    const bytes = Buffer.from(v, 'base64');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return '二进制文件（' + bytes.length + ' 字节）';
    }
  };
  return changedPaths(base, next).map((path) => ({
    path,
    before: decode(base[path]),
    after: decode(next[path]),
  }));
}

// Apply only changed files so dependencies, metadata and executable modes survive replacement.
export async function applyPackage(root: string, before: PackageFiles, after: PackageFiles) {
  const real = await fs.realpath(root);
  for (const relative of changedPaths(before, after)) {
    checkPackagePath(relative);
    const target = path.join(real, relative);
    let component = real;
    for (const part of relative.split('/')) {
      component = path.join(component, part);
      const stat = await fs.lstat(component).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
        return null;
      });
      if (stat?.isSymbolicLink()) throw Error('技能路径包含链接');
    }
    const previous = await fs.readFile(target).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
      return undefined;
    });
    if (previous?.toString('base64') === after[relative]) continue;
    if (previous?.toString('base64') !== before[relative]) throw Error('文件已更新，请重新比较');
    if (after[relative] === undefined) await fs.unlink(target);
    else {
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = path.join(path.dirname(target), '.draft-' + randomUUID());
      try {
        await fs.writeFile(tmp, Buffer.from(after[relative], 'base64'), {
          flag: 'wx',
          mode: previous ? (await fs.stat(target)).mode : undefined,
        });
        await fs.rename(tmp, target);
      } finally {
        await fs.rm(tmp, { force: true });
      }
    }
  }
}
