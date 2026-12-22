import type { ViewerPadstackLimitation, ViewerPadstackMode } from '../../types';

export type PadstackMode = ViewerPadstackMode;
export type PcbPadstackLimitation = ViewerPadstackLimitation;

const MAX_SCAN_DEPTH = 32;
const MAX_PADSTACK_DEPTH = 16;
const MAX_SUMMARY_LAYERS = 8;

type PadstackKind = 'pad' | 'via';

interface ListSpan {
  start: number;
  end: number;
  bodyStart: number;
  bodyEnd: number;
}

interface ParsedPadstack {
  malformed: boolean;
  mode?: 'normal' | PadstackMode;
  layerOverrides: string[];
}

function skipComment(text: string, start: number, limit: number): number {
  let index = start;
  while (index < limit && text[index] !== '\n') index++;
  return index;
}

function skipTrivia(text: string, start: number, limit: number): number {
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
    char === '#' ||
    char === ';'
  );
}

function skipAtom(text: string, start: number, limit: number): number {
  let index = start;
  while (index < limit && !isAtomEnd(text[index])) index++;
  return index;
}

function skipQuoted(
  text: string,
  open: number,
  limit: number
): number | undefined {
  for (let index = open + 1; index < limit; index++) {
    const char = text[index];
    if (char === '\\') {
      index++;
    } else if (char === '"') {
      return index + 1;
    }
  }
  return undefined;
}

function readQuotedString(
  text: string,
  open: number,
  limit: number
): { value: string; next: number } | undefined {
  let value = '';
  for (let index = open + 1; index < limit; index++) {
    const char = text[index]!;
    if (char === '\\') {
      const escaped = text[index + 1];
      if (escaped === undefined || index + 1 >= limit) return undefined;
      value += escaped;
      index++;
    } else if (char === '"') {
      return { value, next: index + 1 };
    } else {
      value += char;
    }
  }
  return undefined;
}

function readTag(
  text: string,
  open: number,
  limit: number
): { tag: string; next: number } | undefined {
  const start = skipTrivia(text, open + 1, limit);
  if (
    start >= limit ||
    text[start] === '(' ||
    text[start] === ')' ||
    text[start] === '"'
  ) {
    return undefined;
  }
  const end = skipAtom(text, start, limit);
  if (end <= start) return undefined;
  return { tag: text.slice(start, end), next: end };
}

function findListEnd(
  text: string,
  open: number,
  limit: number,
  maxDepth: number
): number | undefined {
  let depth = 1;
  let index = skipTrivia(text, open + 1, limit);
  while (index < limit) {
    const char = text[index];
    if (char === '(') {
      if (++depth > maxDepth) return undefined;
      index++;
    } else if (char === ')') {
      if (--depth === 0) return index + 1;
      index++;
    } else if (char === '"') {
      const next = skipQuoted(text, index, limit);
      if (next === undefined) return undefined;
      index = next;
    } else {
      const next = skipAtom(text, index, limit);
      if (next === index) return undefined;
      index = next;
    }
    index = skipTrivia(text, index, limit);
  }
  return undefined;
}

function readListSpan(
  text: string,
  open: number,
  limit: number,
  maxDepth: number
): ListSpan | undefined {
  const end = findListEnd(text, open, limit, maxDepth);
  if (end === undefined) return undefined;
  return { start: open, end, bodyStart: open + 1, bodyEnd: end - 1 };
}

function parseModeChild(
  text: string,
  span: ListSpan
): 'normal' | PadstackMode | undefined {
  const tagInfo = readTag(text, span.start, span.end);
  if (!tagInfo || tagInfo.tag !== 'mode') return undefined;
  const valueStart = skipTrivia(text, tagInfo.next, span.bodyEnd);
  if (
    valueStart >= span.bodyEnd ||
    text[valueStart] === '(' ||
    text[valueStart] === ')' ||
    text[valueStart] === '"'
  ) {
    return undefined;
  }
  const valueEnd = skipAtom(text, valueStart, span.bodyEnd);
  const trailing = skipTrivia(text, valueEnd, span.bodyEnd);
  if (trailing !== span.bodyEnd) return undefined;
  const mode = text.slice(valueStart, valueEnd);
  if (mode === 'normal' || mode === 'front_inner_back' || mode === 'custom') {
    return mode;
  }
  return undefined;
}

function parseLayerOverrideChild(
  text: string,
  span: ListSpan
): string | undefined {
  const tagInfo = readTag(text, span.start, span.end);
  if (!tagInfo || tagInfo.tag !== 'layer') return undefined;
  const valueStart = skipTrivia(text, tagInfo.next, span.bodyEnd);
  if (valueStart >= span.bodyEnd || text[valueStart] !== '"') {
    return undefined;
  }
  const parsed = readQuotedString(text, valueStart, span.bodyEnd);
  if (!parsed || parsed.value.trim().length === 0) {
    return undefined;
  }
  return parsed.value.trim();
}

function parsePadstack(
  text: string,
  open: number,
  limit: number
): ParsedPadstack {
  const span = readListSpan(text, open, limit, MAX_PADSTACK_DEPTH);
  if (!span) {
    return { malformed: true, layerOverrides: [] };
  }
  const tagInfo = readTag(text, span.start, span.end);
  if (!tagInfo || tagInfo.tag !== 'padstack') {
    return { malformed: true, layerOverrides: [] };
  }

  let index = skipTrivia(text, tagInfo.next, span.bodyEnd);
  let mode: 'normal' | PadstackMode | undefined;
  let sawMode = false;
  let sawAnyChild = false;
  const layerOverrides: string[] = [];

  while (index < span.bodyEnd) {
    sawAnyChild = true;
    if (text[index] !== '(') {
      return { malformed: true, layerOverrides };
    }
    const childSpan = readListSpan(
      text,
      index,
      span.bodyEnd,
      MAX_PADSTACK_DEPTH
    );
    if (!childSpan) {
      return { malformed: true, layerOverrides };
    }
    const childTag = readTag(text, childSpan.start, childSpan.end);
    if (!childTag) {
      return { malformed: true, layerOverrides };
    }
    if (childTag.tag === 'mode') {
      if (sawMode) {
        return { malformed: true, layerOverrides };
      }
      sawMode = true;
      const parsedMode = parseModeChild(text, childSpan);
      if (!parsedMode) {
        return { malformed: true, layerOverrides };
      }
      mode = parsedMode;
    } else if (childTag.tag === 'layer') {
      const layerName = parseLayerOverrideChild(text, childSpan);
      if (!layerName) {
        return { malformed: true, layerOverrides };
      }
      layerOverrides.push(layerName);
    }
    index = skipTrivia(text, childSpan.end, span.bodyEnd);
  }

  if (!sawAnyChild) {
    return { malformed: true, layerOverrides: [] };
  }

  return {
    malformed: false,
    ...(mode ? { mode } : {}),
    layerOverrides
  };
}

function collectParentCopperLayers(
  text: string,
  bodyStart: number,
  bodyEnd: number
): string[] {
  const layers: string[] = [];
  let index = skipTrivia(text, bodyStart, bodyEnd);
  while (index < bodyEnd) {
    if (text[index] === '(') {
      const span = readListSpan(text, index, bodyEnd, MAX_SCAN_DEPTH);
      if (!span) break;
      const tagInfo = readTag(text, span.start, span.end);
      if (tagInfo?.tag === 'layers') {
        let cursor = skipTrivia(text, tagInfo.next, span.bodyEnd);
        while (cursor < span.bodyEnd) {
          if (text[cursor] === '"') {
            const quoted = readQuotedString(text, cursor, span.bodyEnd);
            if (!quoted) break;
            if (/^(?:F|B|In\d+|\*)\.Cu$/i.test(quoted.value)) {
              layers.push(quoted.value);
            }
            cursor = quoted.next;
          } else if (text[cursor] === '(') {
            const nestedEnd = findListEnd(
              text,
              cursor,
              span.bodyEnd,
              MAX_SCAN_DEPTH
            );
            if (nestedEnd === undefined) break;
            cursor = nestedEnd;
          } else {
            const atomEnd = skipAtom(text, cursor, span.bodyEnd);
            if (atomEnd === cursor) break;
            const atom = text.slice(cursor, atomEnd);
            if (/^(?:F|B|In\d+|\*)\.Cu$/i.test(atom)) {
              layers.push(atom);
            }
            cursor = atomEnd;
          }
          cursor = skipTrivia(text, cursor, span.bodyEnd);
        }
      }
      index = span.end;
    } else if (text[index] === '"') {
      const next = skipQuoted(text, index, bodyEnd);
      if (next === undefined) break;
      index = next;
    } else {
      const next = skipAtom(text, index, bodyEnd);
      if (next === index) break;
      index = next;
    }
    index = skipTrivia(text, index, bodyEnd);
  }
  return layers;
}

function emptyLimitation(): PcbPadstackLimitation {
  return {
    requiresNativePreview: false,
    padCount: 0,
    viaCount: 0,
    malformedCount: 0,
    padModes: [],
    viaModes: [],
    affectedLayers: [],
    summary: ''
  };
}

export function formatPadstackLimitationReason(
  inspection: Omit<PcbPadstackLimitation, 'summary'>
): string {
  if (!inspection.requiresNativePreview) {
    return '';
  }

  const findings: string[] = [];
  if (inspection.padCount > 0) {
    const modeLabel = inspection.padModes.length
      ? ` (${inspection.padModes.join(', ')})`
      : '';
    findings.push(
      `${inspection.padCount} pad${inspection.padCount === 1 ? '' : 's'} with layer-dependent padstack geometry${modeLabel}`
    );
  }
  if (inspection.viaCount > 0) {
    const modeLabel = inspection.viaModes.length
      ? ` (${inspection.viaModes.join(', ')})`
      : '';
    findings.push(
      `${inspection.viaCount} via${inspection.viaCount === 1 ? '' : 's'} with layer-dependent padstack geometry${modeLabel}`
    );
  }
  if (inspection.malformedCount > 0) {
    findings.push(
      `${inspection.malformedCount} malformed or incomplete padstack definition${inspection.malformedCount === 1 ? '' : 's'}`
    );
  }

  let layerSuffix = '';
  if (inspection.affectedLayers.length > 0) {
    const visible = inspection.affectedLayers.slice(0, MAX_SUMMARY_LAYERS);
    const remaining = inspection.affectedLayers.length - visible.length;
    layerSuffix = ` Affected layers: ${visible.join(', ')}${remaining > 0 ? ` (+${remaining} more)` : ''}.`;
  }

  return (
    `Detected ${findings.join('; ')}.${layerSuffix} ` +
    'Bundled KiCanvas ignores per-layer padstack geometry and would show misleading copper shapes. ' +
    'Select a copper layer in the sidebar and click Inspect native layer (KiCad CLI) or open the board in KiCad.'
  );
}

/** Inspect direct footprint pads and board vias for layer-dependent or
 * malformed `(padstack ...)` expressions without mutating the source or
 * invoking a recursive board-wide parser.
 */
export function inspectPcbPadstackGeometry(
  text: string
): PcbPadstackLimitation {
  if (!text) return emptyLimitation();

  const rootOpen = skipTrivia(text, 0, text.length);
  if (text[rootOpen] !== '(') return emptyLimitation();
  const rootTag = readTag(text, rootOpen, text.length);
  if (!rootTag || rootTag.tag !== 'kicad_pcb') return emptyLimitation();

  let padCount = 0;
  let viaCount = 0;
  let malformedCount = 0;
  const padModes = new Set<PadstackMode>();
  const viaModes = new Set<PadstackMode>();
  const affectedLayers = new Set<string>();

  const inspectOwner = (
    kind: PadstackKind,
    bodyStart: number,
    bodyEnd: number
  ): void => {
    let cursor = skipTrivia(text, bodyStart, bodyEnd);
    let sawPadstack = false;
    while (cursor < bodyEnd) {
      if (text[cursor] === '(') {
        const tagInfo = readTag(text, cursor, bodyEnd);
        if (tagInfo?.tag === 'padstack') {
          sawPadstack = true;
          const parsed = parsePadstack(text, cursor, bodyEnd);
          if (parsed.malformed) {
            malformedCount++;
            const fallbackEnd = findListEnd(
              text,
              cursor,
              bodyEnd,
              MAX_SCAN_DEPTH
            );
            if (fallbackEnd === undefined) return;
            cursor = fallbackEnd;
          } else {
            const isLayerDependent =
              parsed.mode === 'custom' ||
              parsed.mode === 'front_inner_back' ||
              parsed.layerOverrides.length > 0;
            if (isLayerDependent) {
              const recordedMode: PadstackMode =
                parsed.mode === 'front_inner_back'
                  ? 'front_inner_back'
                  : 'custom';
              if (kind === 'pad') {
                padCount++;
                padModes.add(recordedMode);
              } else {
                viaCount++;
                viaModes.add(recordedMode);
              }
              if (parsed.layerOverrides.length > 0) {
                for (const layer of parsed.layerOverrides) {
                  affectedLayers.add(layer);
                }
              } else {
                for (const layer of collectParentCopperLayers(
                  text,
                  bodyStart,
                  bodyEnd
                )) {
                  affectedLayers.add(layer);
                }
              }
            }
            const end = findListEnd(text, cursor, bodyEnd, MAX_PADSTACK_DEPTH);
            if (end === undefined) return;
            cursor = end;
          }
        } else {
          const end = findListEnd(text, cursor, bodyEnd, MAX_SCAN_DEPTH);
          if (end === undefined) return;
          cursor = end;
        }
      } else if (text[cursor] === '"') {
        const next = skipQuoted(text, cursor, bodyEnd);
        if (next === undefined) return;
        cursor = next;
      } else {
        const next = skipAtom(text, cursor, bodyEnd);
        if (next === cursor) return;
        cursor = next;
      }
      cursor = skipTrivia(text, cursor, bodyEnd);
    }
    if (!sawPadstack) return;
  };

  let index = skipTrivia(text, rootTag.next, text.length);
  while (index < text.length && text[index] !== ')') {
    if (text[index] !== '(') {
      if (text[index] === '"') {
        const next = skipQuoted(text, index, text.length);
        if (next === undefined) break;
        index = next;
      } else {
        const next = skipAtom(text, index, text.length);
        if (next === index) break;
        index = next;
      }
      index = skipTrivia(text, index, text.length);
      continue;
    }

    const childTag = readTag(text, index, text.length);
    if (!childTag) break;
    if (childTag.tag === 'via') {
      const viaSpan = readListSpan(text, index, text.length, MAX_SCAN_DEPTH);
      if (!viaSpan) {
        if (text.slice(index).includes('(padstack')) malformedCount++;
        break;
      }
      inspectOwner('via', childTag.next, viaSpan.bodyEnd);
      index = viaSpan.end;
    } else if (childTag.tag === 'footprint') {
      const fpSpan = readListSpan(text, index, text.length, MAX_SCAN_DEPTH);
      if (!fpSpan) {
        if (text.slice(index).includes('(padstack')) malformedCount++;
        break;
      }
      let fpCursor = skipTrivia(text, childTag.next, fpSpan.bodyEnd);
      while (fpCursor < fpSpan.bodyEnd) {
        if (text[fpCursor] === '(') {
          const padTag = readTag(text, fpCursor, fpSpan.bodyEnd);
          if (padTag?.tag === 'pad') {
            const padSpan = readListSpan(
              text,
              fpCursor,
              fpSpan.bodyEnd,
              MAX_SCAN_DEPTH
            );
            if (!padSpan) {
              if (text.slice(fpCursor, fpSpan.bodyEnd).includes('(padstack')) {
                malformedCount++;
              }
              break;
            }
            inspectOwner('pad', padTag.next, padSpan.bodyEnd);
            fpCursor = padSpan.end;
          } else {
            const end = findListEnd(
              text,
              fpCursor,
              fpSpan.bodyEnd,
              MAX_SCAN_DEPTH
            );
            if (end === undefined) break;
            fpCursor = end;
          }
        } else if (text[fpCursor] === '"') {
          const next = skipQuoted(text, fpCursor, fpSpan.bodyEnd);
          if (next === undefined) break;
          fpCursor = next;
        } else {
          const next = skipAtom(text, fpCursor, fpSpan.bodyEnd);
          if (next === fpCursor) break;
          fpCursor = next;
        }
        fpCursor = skipTrivia(text, fpCursor, fpSpan.bodyEnd);
      }
      index = fpSpan.end;
    } else {
      const end = findListEnd(text, index, text.length, MAX_SCAN_DEPTH);
      if (end === undefined) break;
      index = end;
    }
    index = skipTrivia(text, index, text.length);
  }

  const partial: Omit<PcbPadstackLimitation, 'summary'> = {
    requiresNativePreview: padCount > 0 || viaCount > 0 || malformedCount > 0,
    padCount,
    viaCount,
    malformedCount,
    padModes: [...padModes].sort(),
    viaModes: [...viaModes].sort(),
    affectedLayers: [...affectedLayers].sort()
  };

  return {
    ...partial,
    summary: formatPadstackLimitationReason(partial)
  };
}
