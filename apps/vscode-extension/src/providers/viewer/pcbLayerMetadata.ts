import { SExpressionParser } from '../../language/sExpressionParser';
import type { ViewerLayerInfo } from '../../types';

// Keep even malformed layer tables within the existing large-file metadata
// prefix budget. The board itself is never passed to the recursive parser.
const MAX_LAYER_TABLE_LENGTH = 512 * 1024;

function skipTrivia(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const char = text[index]!;
    if (char === ';' || char === '#') {
      const newline = text.indexOf('\n', index + 1);
      index = newline < 0 ? text.length : newline + 1;
    } else if (char.trim() === '') {
      index++;
    } else {
      break;
    }
  }
  return index;
}

function listTag(text: string, open: number): string | undefined {
  const token = /[^\s()";#]+/y;
  token.lastIndex = skipTrivia(text, open + 1);
  return token.exec(text)?.[0];
}

function skipQuoted(text: string, open: number): number {
  for (let index = open + 1; index < text.length; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === '"') return index + 1;
  }
  return text.length;
}

/** Find only a complete direct child of the PCB root, without building a
 * board-wide AST or splitting the whole file into lines. A complete table in
 * a truncated metadata prefix is usable, even if the rest of the board isn't.
 */
function findLayerTable(text: string): string | undefined {
  const root = skipTrivia(text, 0);
  if (text[root] !== '(' || listTag(text, root) !== 'kicad_pcb')
    return undefined;

  let depth = 1;
  let start = -1;
  let index = root + 1;
  while (index < text.length) {
    if (start >= 0 && index - start >= MAX_LAYER_TABLE_LENGTH) return undefined;
    const char = text[index];
    if (char === ';' || char === '#') {
      index = skipTrivia(text, index);
      continue;
    }
    if (char === '"') {
      index = skipQuoted(text, index);
      continue;
    }
    if (char === '(') {
      if (depth === 1 && listTag(text, index) === 'layers') start = index;
      depth++;
      // Real layer entries are flat lists. Reject deeper structures before
      // invoking the recursive parser, including malicious nested input.
      if (start >= 0 && depth > 3) return undefined;
    } else if (char === ')') {
      depth--;
      if (depth === 0) return undefined;
      if (start >= 0 && depth === 1) {
        return text.slice(start, index + 1);
      }
    }
    index++;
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
