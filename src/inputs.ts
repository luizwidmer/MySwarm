import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

const maxBytes = 8 * 1024;
const plainName = /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*\.(?:txt|csv|tsv|md)$/iu;
const device = /^(?:con|prn|aux|nul|(?:com|lpt)[0-9¹²³])\./i;
const sensitive =
  /secret|credential|password|passwd|passphrase|token|private|cookie|session|(?:api|access|signing|ssh)[_.-]?key/i;
const sensitivePart =
  /(?:^|[_.-])(?:env|auth|oauth|creds?|pwd|keys?|keychain|keystore|vault|id_rsa|id_ed25519)(?:[_.-]|$)/i;
const credentialField =
  /(?:password|passwd|passphrase|secret(?:[_-]access)?(?:[_-]key)?|token|api[_-]?key|authorization)["']?[ \t]*(?:[:=,\t]|\r?\n)/i;
const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export function eligibleInput(goal: string, name: string) {
  if (name.length > 255 || !plainName.test(name) || name.includes('..')) return false;
  if (device.test(name) || sensitive.test(name) || sensitivePart.test(name)) return false;
  // Only dots need escaping after the filename allowlist. A sentence may end after the extension.
  const literal = name.replaceAll('.', '\\.');
  const before = /(?:^|[\s"'‘“(\[{<`,;])/.source;
  const after = /(?=$|[\s"'’”)\]}>`,;]|[.:!?](?:\s|$))/.source;
  return new RegExp(before + literal + after, 'u').test(goal);
}

export type InputStatus = { name: string; state: 'present' | 'missing' | 'unknown' };

// Check directory entries only. A filtered input or an inaccessible workspace
// is never evidence that a file was absent at dispatch.
export function inspectInputs(workspace: string, goal: string, names: readonly string[]): InputStatus[] {
  return [...new Set(names)].slice(0, 4).map((name): InputStatus => {
    const unknown: InputStatus = { name, state: 'unknown' };
    if (!isAbsolute(workspace) || !eligibleInput(goal, name)) return unknown;
    try {
      const path = join(workspace, name);
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (!file) return statSync(workspace).isDirectory() ? { name, state: 'missing' } : unknown;
      if (file.isFile() && file.nlink === 1 && relative(path, realpathSync.native(path)) === '')
        return { name, state: 'present' };
    } catch {
      // A filesystem error does not settle an existence check.
    }
    return unknown;
  });
}

export function readInputs(
  workspace: string,
  goal: string,
  requested: readonly string[],
  skipped?: (name: string, reason: string) => void,
): Record<string, string> {
  return readText(workspace, goal, requested, maxBytes, (name) => eligibleInput(goal, name), skipped);
}
function readText(
  workspace: string,
  goal: string,
  requested: readonly string[],
  limit: number,
  allowed: (name: string) => boolean,
  skipped?: (name: string, reason: string) => void,
) {
  const result: Record<string, string> = {};
  if (!Array.isArray(requested) || !requested.length || typeof goal !== 'string' || !goal) return result;
  if (typeof workspace !== 'string' || !isAbsolute(workspace)) return result;

  const bytes = Buffer.alloc(limit);
  let used = 0;
  for (const name of new Set(requested.slice(0, 4))) {
    try {
      if (typeof name !== 'string') continue;
      if (!allowed(name)) {
        skipped?.(name, 'ineligible name or absent from goal');
        continue;
      }
      const path = join(workspace, name);
      const file = lstatSync(path, { bigint: true });
      if (!file.isFile() || file.nlink !== 1n || relative(path, realpathSync.native(path)) !== '') {
        skipped?.(name, 'not a regular workspace file');
        continue;
      }
      if (file.size > limit - used) {
        skipped?.(name, 'exceeds remaining byte limit');
        continue;
      }

      const fd = openSync(path, flags);
      try {
        // Check the opened file before reading, including on systems without O_NOFOLLOW.
        const stat = fstatSync(fd, { bigint: true });
        if (
          !stat.isFile() ||
          stat.nlink !== 1n ||
          stat.dev !== file.dev ||
          stat.ino !== file.ino ||
          stat.size !== file.size
        ) {
          skipped?.(name, 'file changed before reading');
          continue;
        }
        const start = used;
        used += readSync(fd, bytes, start, Number(stat.size), 0);
        if (used - start !== Number(stat.size) || fstatSync(fd, { bigint: true }).size !== stat.size) {
          skipped?.(name, 'file changed while reading');
          continue;
        }
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          bytes.subarray(start, used),
        );
        if (
          /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text) ||
          /-----BEGIN [\w ]*PRIVATE KEY-----/i.test(text) ||
          credentialField.test(text)
        ) {
          skipped?.(name, 'non-text or sensitive content');
          continue;
        }
        result[name] = text;
      } finally {
        closeSync(fd);
      }
    } catch {
      skipped?.(name, 'unavailable or invalid UTF-8');
    }
  }
  return result;
}

// Only flag direct accent loss in visible static copy when the source asks for exact spelling.
// A dynamic page, a translation or a missing phrase still needs an independent acceptance check.
export function exactNames(sources: Record<string, string>) {
  const names = new Set<string>();
  for (const source of Object.values(sources)) {
    if (!/spell(?:ing)?|exact|verbatim|preserv|grafia|acentos/iu.test(source)) continue;
    for (const match of source.matchAll(/["“]([\p{L}\p{M} .'’-]{2,70})["”]/gu)) {
      const phrase = match[1].normalize('NFC');
      if (/\p{M}/u.test(phrase.normalize('NFD'))) names.add(phrase);
      if (names.size === 8) break;
    }
  }
  return [...names].slice(0, 8);
}
export const escapedName = (phrase: string) =>
  phrase.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
export function spellingIssue(workspace: string, owns: string[], names: string[]) {
  if (!names.length) return;
  const pages = readText(
    workspace,
    'html',
    owns,
    512 * 1024,
    (name) =>
      name.length <= 255 &&
      /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*\.html?$/iu.test(name) &&
      !device.test(name) &&
      !sensitive.test(name) &&
      !sensitivePart.test(name),
  );
  for (const [file, html] of Object.entries(pages)) {
    const copy = html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .normalize('NFC')
      .toLowerCase();
    for (const name of names) {
      const folded = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('.', '\\.');
      if (new RegExp('(?:^|[^\\p{L}\\p{M}])' + folded + '(?![\\p{L}\\p{M}])', 'u').test(copy))
        return (
          'Static check found missing accent marks in ' +
          file +
          '. Restore the quoted spelling from the source (JSON escapes: ' +
          escapedName(name) +
          ') and check every occurrence.'
        );
    }
  }
}
