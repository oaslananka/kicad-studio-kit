import type { ViewerPadstackLimitation, ViewerPadstackMode } from '../../types';
import { findListEnd, skipAtom, skipTrivia } from './pcbLayerMetadata';

export type PadstackMode = ViewerPadstackMode;
export type PcbPadstackLimitation = ViewerPadstackLimitation;

const MAX_SCAN_DEPTH = 32;
const MAX_PADSTACK_DEPTH = 16;
const MAX_SUMMARY_LAYERS = 8;
const COPPER_LAYER_PATTERN = /^(?:F|B|In\d+|\*)\.Cu$/i;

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

interface PadstackParseState {
  mode?: 'normal' | PadstackMode;
  sawMode: boolean;
  layerOverrides: string[];
}

interface PadstackAccumulator {
  padCount: number;
  viaCount: number;
  malformedCount: number;
  padModes: Set<PadstackMode>;
  viaModes: Set<PadstackMode>;
  affectedLayers: Set<string>;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'en');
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

function skipSexpToken(
  text: string,
  index: number,
  limit: number,
  maxDepth: number
): number | undefined {
  const char = text[index];
  if (char === '(') return findListEnd(text, index, limit, maxDepth);
  if (char === '"') return skipQuoted(text, index, limit);
  const next = skipAtom(text, index, limit);
  return next === index ? undefined : next;
}

function visitChildLists(
  text: string,
  bodyStart: number,
  bodyEnd: number,
  onList: (
    open: number,
    tagInfo: { tag: string; next: number } | undefined
  ) => number | undefined
): void {
  let cursor = skipTrivia(text, bodyStart, bodyEnd);
  while (cursor < bodyEnd && text[cursor] !== ')') {
    const next =
      text[cursor] === '('
        ? onList(cursor, readTag(text, cursor, bodyEnd))
        : skipSexpToken(text, cursor, bodyEnd, MAX_SCAN_DEPTH);
    if (next === undefined) return;
    cursor = skipTrivia(text, next, bodyEnd);
  }
}

function parseModeChild(
  text: string,
  span: ListSpan
): 'normal' | PadstackMode | undefined {
  const tagInfo = readTag(text, span.start, span.end);
  if (tagInfo?.tag !== 'mode') return undefined;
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
  if (tagInfo?.tag !== 'layer') return undefined;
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

function applyPadstackChild(
  text: string,
  childSpan: ListSpan,
  state: PadstackParseState
): boolean {
  const childTag = readTag(text, childSpan.start, childSpan.end);
  if (!childTag) return false;
  if (childTag.tag === 'mode') {
    if (state.sawMode) return false;
    state.sawMode = true;
    const parsedMode = parseModeChild(text, childSpan);
    if (!parsedMode) return false;
    state.mode = parsedMode;
    return true;
  }
  if (childTag.tag === 'layer') {
    const layerName = parseLayerOverrideChild(text, childSpan);
    if (!layerName) return false;
    state.layerOverrides.push(layerName);
  }
  return true;
}

function parsePadstack(
  text: string,
  open: number,
  limit: number
): ParsedPadstack {
  const span = readListSpan(text, open, limit, MAX_PADSTACK_DEPTH);
  const tagInfo = span ? readTag(text, span.start, span.end) : undefined;
  if (!span || tagInfo?.tag !== 'padstack') {
    return { malformed: true, layerOverrides: [] };
  }

  let index = skipTrivia(text, tagInfo.next, span.bodyEnd);
  let sawAnyChild = false;
  const state: PadstackParseState = { sawMode: false, layerOverrides: [] };

  while (index < span.bodyEnd) {
    sawAnyChild = true;
    if (text[index] !== '(') {
      return { malformed: true, layerOverrides: state.layerOverrides };
    }
    const childSpan = readListSpan(
      text,
      index,
      span.bodyEnd,
      MAX_PADSTACK_DEPTH
    );
    if (!childSpan || !applyPadstackChild(text, childSpan, state)) {
      return { malformed: true, layerOverrides: state.layerOverrides };
    }
    index = skipTrivia(text, childSpan.end, span.bodyEnd);
  }

  if (!sawAnyChild) {
    return { malformed: true, layerOverrides: [] };
  }

  return {
    malformed: false,
    ...(state.mode ? { mode: state.mode } : {}),
    layerOverrides: state.layerOverrides
  };
}

function readCopperLayerToken(
  text: string,
  cursor: number,
  bodyEnd: number,
  layers: string[]
): number | undefined {
  const char = text[cursor];
  if (char === '"') {
    const quoted = readQuotedString(text, cursor, bodyEnd);
    if (!quoted) return undefined;
    if (COPPER_LAYER_PATTERN.test(quoted.value)) {
      layers.push(quoted.value);
    }
    return quoted.next;
  }
  if (char === '(') {
    return findListEnd(text, cursor, bodyEnd, MAX_SCAN_DEPTH);
  }
  const atomEnd = skipAtom(text, cursor, bodyEnd);
  if (atomEnd === cursor) return undefined;
  const atom = text.slice(cursor, atomEnd);
  if (COPPER_LAYER_PATTERN.test(atom)) {
    layers.push(atom);
  }
  return atomEnd;
}

function collectCopperLayersFromList(
  text: string,
  bodyStart: number,
  bodyEnd: number,
  layers: string[]
): void {
  let cursor = skipTrivia(text, bodyStart, bodyEnd);
  while (cursor < bodyEnd) {
    const next = readCopperLayerToken(text, cursor, bodyEnd, layers);
    if (next === undefined) return;
    cursor = skipTrivia(text, next, bodyEnd);
  }
}

function collectParentCopperLayers(
  text: string,
  bodyStart: number,
  bodyEnd: number
): string[] {
  const layers: string[] = [];
  visitChildLists(text, bodyStart, bodyEnd, (open, tagInfo) => {
    const span = readListSpan(text, open, bodyEnd, MAX_SCAN_DEPTH);
    if (!span) return undefined;
    if (tagInfo?.tag === 'layers') {
      collectCopperLayersFromList(text, tagInfo.next, span.bodyEnd, layers);
    }
    return span.end;
  });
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

function formatOwnerFinding(
  count: number,
  singular: string,
  plural: string,
  modes: PadstackMode[]
): string {
  const noun = count === 1 ? singular : plural;
  const modeLabel = modes.length ? ` (${modes.join(', ')})` : '';
  return `${count} ${noun} with layer-dependent padstack geometry${modeLabel}`;
}

function formatAffectedLayersSuffix(affectedLayers: string[]): string {
  if (affectedLayers.length === 0) return '';
  const visible = affectedLayers.slice(0, MAX_SUMMARY_LAYERS);
  const remaining = affectedLayers.length - visible.length;
  const overflow = remaining > 0 ? ` (+${remaining} more)` : '';
  return ` Affected layers: ${visible.join(', ')}${overflow}.`;
}

export function formatPadstackLimitationReason(
  inspection: Omit<PcbPadstackLimitation, 'summary'>
): string {
  if (!inspection.requiresNativePreview) {
    return '';
  }

  const findings: string[] = [];
  if (inspection.padCount > 0) {
    findings.push(
      formatOwnerFinding(
        inspection.padCount,
        'pad',
        'pads',
        inspection.padModes
      )
    );
  }
  if (inspection.viaCount > 0) {
    findings.push(
      formatOwnerFinding(
        inspection.viaCount,
        'via',
        'vias',
        inspection.viaModes
      )
    );
  }
  if (inspection.malformedCount > 0) {
    const noun = inspection.malformedCount === 1 ? 'definition' : 'definitions';
    findings.push(
      `${inspection.malformedCount} malformed or incomplete padstack ${noun}`
    );
  }

  const layerSuffix = formatAffectedLayersSuffix(inspection.affectedLayers);
  return (
    `Detected ${findings.join('; ')}.${layerSuffix} ` +
    'Bundled KiCanvas ignores per-layer padstack geometry and would show misleading copper shapes. ' +
    'Select a copper layer in the sidebar and click Inspect native layer (KiCad CLI) or open the board in KiCad.'
  );
}

function recordValidPadstack(
  kind: PadstackKind,
  parsed: ParsedPadstack,
  text: string,
  bodyStart: number,
  bodyEnd: number,
  acc: PadstackAccumulator
): void {
  const isLayerDependent =
    parsed.mode === 'custom' ||
    parsed.mode === 'front_inner_back' ||
    parsed.layerOverrides.length > 0;
  if (!isLayerDependent) return;

  const recordedMode: PadstackMode =
    parsed.mode === 'front_inner_back' ? 'front_inner_back' : 'custom';
  if (kind === 'pad') {
    acc.padCount++;
    acc.padModes.add(recordedMode);
  } else {
    acc.viaCount++;
    acc.viaModes.add(recordedMode);
  }

  const layers =
    parsed.layerOverrides.length > 0
      ? parsed.layerOverrides
      : collectParentCopperLayers(text, bodyStart, bodyEnd);
  for (const layer of layers) {
    acc.affectedLayers.add(layer);
  }
}

function inspectOwnerPadstacks(
  text: string,
  kind: PadstackKind,
  bodyStart: number,
  bodyEnd: number,
  acc: PadstackAccumulator
): void {
  visitChildLists(text, bodyStart, bodyEnd, (cursor, tagInfo) => {
    if (tagInfo?.tag !== 'padstack') {
      return findListEnd(text, cursor, bodyEnd, MAX_SCAN_DEPTH);
    }
    const parsed = parsePadstack(text, cursor, bodyEnd);
    if (parsed.malformed) {
      acc.malformedCount++;
      return findListEnd(text, cursor, bodyEnd, MAX_SCAN_DEPTH);
    }
    recordValidPadstack(kind, parsed, text, bodyStart, bodyEnd, acc);
    return findListEnd(text, cursor, bodyEnd, MAX_PADSTACK_DEPTH);
  });
}

function inspectFootprintPads(
  text: string,
  bodyStart: number,
  bodyEnd: number,
  acc: PadstackAccumulator
): void {
  visitChildLists(text, bodyStart, bodyEnd, (fpCursor, padTag) => {
    if (padTag?.tag !== 'pad') {
      return findListEnd(text, fpCursor, bodyEnd, MAX_SCAN_DEPTH);
    }
    const padSpan = readListSpan(text, fpCursor, bodyEnd, MAX_SCAN_DEPTH);
    if (!padSpan) {
      if (text.slice(fpCursor, bodyEnd).includes('(padstack')) {
        acc.malformedCount++;
      }
      return undefined;
    }
    inspectOwnerPadstacks(text, 'pad', padTag.next, padSpan.bodyEnd, acc);
    return padSpan.end;
  });
}

function inspectTopLevelNode(
  text: string,
  open: number,
  tagInfo: { tag: string; next: number } | undefined,
  acc: PadstackAccumulator
): number | undefined {
  if (!tagInfo) return undefined;
  if (tagInfo.tag === 'via' || tagInfo.tag === 'footprint') {
    const span = readListSpan(text, open, text.length, MAX_SCAN_DEPTH);
    if (!span) {
      if (text.slice(open).includes('(padstack')) acc.malformedCount++;
      return undefined;
    }
    if (tagInfo.tag === 'via') {
      inspectOwnerPadstacks(text, 'via', tagInfo.next, span.bodyEnd, acc);
    } else {
      inspectFootprintPads(text, tagInfo.next, span.bodyEnd, acc);
    }
    return span.end;
  }
  return findListEnd(text, open, text.length, MAX_SCAN_DEPTH);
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
  if (rootTag?.tag !== 'kicad_pcb') return emptyLimitation();

  const acc: PadstackAccumulator = {
    padCount: 0,
    viaCount: 0,
    malformedCount: 0,
    padModes: new Set<PadstackMode>(),
    viaModes: new Set<PadstackMode>(),
    affectedLayers: new Set<string>()
  };

  visitChildLists(text, rootTag.next, text.length, (open, tagInfo) =>
    inspectTopLevelNode(text, open, tagInfo, acc)
  );

  const partial: Omit<PcbPadstackLimitation, 'summary'> = {
    requiresNativePreview:
      acc.padCount > 0 || acc.viaCount > 0 || acc.malformedCount > 0,
    padCount: acc.padCount,
    viaCount: acc.viaCount,
    malformedCount: acc.malformedCount,
    padModes: [...acc.padModes].sort(compareText),
    viaModes: [...acc.viaModes].sort(compareText),
    affectedLayers: [...acc.affectedLayers].sort(compareText)
  };

  return {
    ...partial,
    summary: formatPadstackLimitationReason(partial)
  };
}
