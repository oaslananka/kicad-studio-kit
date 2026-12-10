import { extractPcbLayers } from '../../src/providers/viewer/pcbLayerMetadata';
import { SExpressionParser } from '../../src/language/sExpressionParser';

const table =
  '(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))';
const expected = [
  { name: 'F.Cu', kind: 'signal', visible: true },
  { name: 'B.Cu', kind: 'signal', visible: true },
  { name: 'Edge.Cuts', kind: 'user', visible: true }
];

describe('PCB layer table metadata (#1085)', () => {
  it.each([
    `(kicad_pcb ${table})`,
    '(kicad_pcb\r\n  (layers\r\n (0\n "F.Cu"\t signal)\n (31 "B.Cu" signal)\n (44 "Edge.Cuts" user)\n ))',
    `(kicad_pcb (general (layers (99 "Nested" user))) ${table})`,
    `(kicad_pcb (property "note" "(layers (99 \\"Fake\\" user))") ; (layers (99 "Fake" user))\n ${table})`,
    `# preamble\n (kicad_pcb ( # comment\n layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user)))`,
    `(kicad_pcb ${table} (footprint`
  ])('extracts complete direct-child tables: %s', (source) => {
    expect(extractPcbLayers(source)).toEqual(expected);
  });

  it('keeps escaped names, ordering and kinds, ignoring optional display labels', () => {
    expect(
      extractPcbLayers(
        '(kicad_pcb (layers (44 "Edge.Cuts" user "Outline") (7 "A\\"B\\\\C" power)))'
      )
    ).toEqual([
      { name: 'Edge.Cuts', kind: 'user', visible: true },
      { name: 'A"B\\C', kind: 'power', visible: true }
    ]);
  });

  it.each([
    '',
    '(not_a_board (layers (0 "Fake" user)))',
    '(kicad_pcb (footprint "X" (pad "1" smd rect (layers "F.Cu"))))',
    '(kicad_pcb (layers (0 "F.Cu" signal)',
    '(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu',
    '(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" (nested))))',
    '(kicad_pcb (layers (0 "F.Cu" signal) (broken)))',
    '(kicad_pcb (layers (0 "F.Cu" signal) garbage))',
    '(kicad_pcb (layers (-1 "F.Cu" signal)))',
    '(kicad_pcb (layers (0.5 "F.Cu" signal)))',
    '(kicad_pcb (layers (0 "" signal)))',
    '(kicad_pcb (layers (0 "F.Cu" "signal")))',
    '(kicad_pcb (layers (0 "F.Cu" 123)))',
    '(kicad_pcb (layers_extra (0 "Fake" user)))'
  ])(
    'returns no guessed metadata for malformed or missing tables: %s',
    (source) => {
      expect(extractPcbLayers(source)).toEqual([]);
    }
  );

  it('parses only the table, not the large board or incomplete metadata prefix', () => {
    const parse = jest.spyOn(SExpressionParser.prototype, 'parse');
    try {
      const huge = `(kicad_pcb ${table} ${'(segment (start 0 0) (end 1 1))'.repeat(300000)})`;
      expect(extractPcbLayers(huge)).toEqual(expected);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(parse).toHaveBeenCalledWith(table);
      parse.mockClear();
      expect(extractPcbLayers(huge.slice(0, 512 * 1024))).toEqual(expected);
      expect(parse).toHaveBeenCalledWith(table);
    } finally {
      parse.mockRestore();
    }
  });

  it('rejects malformed atom quotes and semicolons that could hide nesting', () => {
    const parse = jest.spyOn(SExpressionParser.prototype, 'parse');
    try {
      const nested = '('.repeat(64) + ')'.repeat(64);
      for (const atom of [`junk"${nested}"`, `junk;${nested}\n`]) {
        expect(
          extractPcbLayers(`(kicad_pcb (layers (0 "F.Cu" signal ${atom})))`)
        ).toEqual([]);
      }
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('compares only exact tags, including long decoy atoms', () => {
    expect(
      extractPcbLayers(
        `(kicad_pcb (layers${'x'.repeat(600000)} (0 "Fake" signal)) ${table})`
      )
    ).toEqual(expected);
    expect(extractPcbLayers(`(kicad_pcb_extra ${table})`)).toEqual([]);
  });

  it('rejects oversized or deeply nested table input before recursive parsing', () => {
    const parse = jest.spyOn(SExpressionParser.prototype, 'parse');
    try {
      expect(
        extractPcbLayers(
          `(kicad_pcb (layers (0 "${'x'.repeat(512 * 1024)}" signal)))`
        )
      ).toEqual([]);
      expect(
        extractPcbLayers(
          `(kicad_pcb (layers ${'('.repeat(10000)} ${')'.repeat(10000)}))`
        )
      ).toEqual([]);
      expect(
        extractPcbLayers(
          `(kicad_pcb (layers ;${'x'.repeat(512 * 1024)}\n (0 "F.Cu" signal)))`
        )
      ).toEqual([]);
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });
});
