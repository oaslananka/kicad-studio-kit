import { SExpressionParser } from '../../language/sExpressionParser';
import type { ViewerLayerInfo } from '../../types';

// Keep even malformed layer tables within the existing large-file metadata
// prefix budget. The board itself is never passed to the recursive parser.
const MAX_LAYER_TABLE_LENGTH = 512 * 1024;

function skipComment(text: string, start: number, limit: number): number {
  let index = start;
  while (index < limit && text[index] !== '\n') index++;
  return index;
}

export function skipTrivia(text: string, start: number, limit: number): number {
  let index = start;
  while (index < limit) {
    const char = text[index]!;
    if (char === ';' || char === '#') {
      index = skipComment(text, index + 1, limit);
    } else if (char.trim() === '') {
      index++;
    } else {
      break;
    }
  }
  return index;
}

function isAtomEnd(char: string | undefined): boolean {
  return (
    char === undefined ||
    char.trim() === '' ||
    char === '(' ||
    char === ')' ||
    char === '#'
  );
}

export function skipAtom(text: string, start: number, limit: number): number {
  let index = start;
  while (index < limit && !isAtomEnd(text[index])) index++;
  return index;
}

function hasTag(text: string, open: number, tag: string): boolean {
  const start = skipTrivia(text, open + 1, text.length);
  return text.startsWith(tag, start) && isAtomEnd(text[start + tag.length]);
}

function skipQuoted(text: string, open: number, limit: number): number {
  for (let index = open + 1; index < limit; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '"') return index + 1;
  }
  return limit;
}

/** Match the parser's token boundaries: a quote or semicolon inside an
 * unquoted atom is not a string or comment opener. This prevents malformed
 * atoms from hiding parentheses from the iterative depth check.
 */
function skipValue(text: string, start: number, limit: number): number {
  return text[start] === '"'
    ? skipQuoted(text, start, limit)
    : skipAtom(text, start, limit);
}

export function findListEnd(
  text: string,
  open: number,
  limit: number,
  maxDepth: number
): number | undefined {
  let depth = 1;
  let index = skipTrivia(text, open + 1, limit);
  while (index < limit) {
    switch (text[index]) {
      case '(':
        if (++depth > maxDepth) return undefined;
        index++;
        break;
      case ')':
        if (--depth === 0) return index + 1;
        index++;
        break;
      default:
        index = skipValue(text, index, limit);
    }
    index = skipTrivia(text, index, limit);
  }
  return undefined;
}

/** Find only a complete direct child of the PCB root, without building a
 * board-wide AST or splitting the whole file into lines. A complete table in
 * a truncated metadata prefix is usable, even if the rest of the board isn't.
 */
function findLayerTable(text: string): string | undefined {
  const root = skipTrivia(text, 0, text.length);
  if (text[root] !== '(' || !hasTag(text, root, 'kicad_pcb')) return undefined;

  let index = skipTrivia(text, root + 1, text.length) + 'kicad_pcb'.length;
  index = skipTrivia(text, index, text.length);
  while (text[index] === '(') {
    const isTable = hasTag(text, index, 'layers');
    const limit = isTable
      ? Math.min(text.length, index + MAX_LAYER_TABLE_LENGTH)
      : text.length;
    // The table contains flat row lists. Bound both size and nesting before
    // passing it to the existing recursive parser.
    const end = findListEnd(text, index, limit, isTable ? 2 : Infinity);
    if (end === undefined) return undefined;
    if (isTable) return text.slice(index, end);
    index = skipTrivia(text, end, text.length);
  }
  return undefined;
}

export function extractPcbLayers(text: string): ViewerLayerInfo[] {
  const table = findLayerTable(text);
  if (!table) return [];
  const parser = new SExpressionParser();
  const root = parser.parse(table);
  if (parser.getErrors(root).length > 0) return [];
  const entries = parser.findNode(root, 'layers')?.children?.slice(1) ?? [];
  const layers: ViewerLayerInfo[] = [];
  for (const entry of entries) {
    const [id, name, kind] = entry.children ?? [];
    if (
      entry.type !== 'list' ||
      id?.type !== 'number' ||
      typeof id.value !== 'number' ||
      !Number.isSafeInteger(id.value) ||
      id.value < 0 ||
      name?.type !== 'string' ||
      typeof name.value !== 'string' ||
      name.value.length === 0 ||
      kind?.type !== 'atom' ||
      typeof kind.value !== 'string' ||
      !/^[A-Za-z_.-]+$/.test(kind.value)
    ) {
      return [];
    }
    layers.push({ name: name.value, kind: kind.value, visible: true });
  }
  return layers;
}
