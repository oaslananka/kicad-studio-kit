import { inspectPcbPadstackGeometry } from '../../src/providers/viewer/pcbPadstackGeometry';

describe('inspectPcbPadstackGeometry (#1093)', () => {
  it('returns neutral result for ordinary boards without layer-dependent padstacks', () => {
    const ordinaryBoard = `(kicad_pcb (version 20250114)
      (layers
        (0 "F.Cu" signal)
        (1 "In1.Cu" signal)
        (2 "In2.Cu" signal)
        (31 "B.Cu" signal))
      (footprint "R_0603"
        (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Paste" "F.Mask"))
        (pad "2" thru_hole circle (at 2 0) (size 1.2 1.2) (drill 0.6) (layers "*.Cu" "*.Mask"))
        (pad "3" thru_hole circle (at 4 0) (size 1.2 1.2) (drill 0.6) (layers "*.Cu")
          (padstack (mode normal))))
      (via (at 10 10) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1)))`;

    const result = inspectPcbPadstackGeometry(ordinaryBoard);
    expect(result).toEqual({
      requiresNativePreview: false,
      padCount: 0,
      viaCount: 0,
      malformedCount: 0,
      padModes: [],
      viaModes: [],
      affectedLayers: [],
      summary: ''
    });
  });

  it('detects the #1093 four-layer custom padstack fixture accurately', () => {
    const fixture = `(kicad_pcb (version 20260201)
      (layers
        (0 "F.Cu" signal)
        (1 "In1.Cu" signal)
        (2 "In2.Cu" signal)
        (31 "B.Cu" signal))
      (footprint "TEST:Padstack"
        (pad "1" thru_hole circle (at 50 50) (size 1 1) (drill 0.5) (layers "*.Cu")
          (padstack
            (mode custom)
            (layer "In1.Cu" (shape circle) (size 1.4 1.4))
            (layer "In2.Cu" (shape circle) (size 1.8 1.8))
            (layer "B.Cu" (shape circle) (size 2.2 2.2))))))`;

    const before = fixture;
    const result = inspectPcbPadstackGeometry(fixture);
    expect(fixture).toBe(before);
    expect(result.requiresNativePreview).toBe(true);
    expect(result.padCount).toBe(1);
    expect(result.viaCount).toBe(0);
    expect(result.malformedCount).toBe(0);
    expect(result.padModes).toEqual(['custom']);
    expect(result.viaModes).toEqual([]);
    expect(result.affectedLayers).toEqual(['B.Cu', 'In1.Cu', 'In2.Cu']);
    expect(result.summary).toContain(
      '1 pad with layer-dependent padstack geometry (custom)'
    );
    expect(result.summary).toContain('B.Cu, In1.Cu, In2.Cu');
    expect(result.summary).toContain('Inspect native layer');
    expect(result.summary).not.toContain('Interactive render is disabled');
  });

  it('detects front_inner_back padstack mode and falls back to parent copper layers', () => {
    const board = `(kicad_pcb (version 20260201)
      (footprint "FP"
        (pad "1" thru_hole circle (at 0 0) (size 1 1) (drill 0.5) (layers "*.Cu" "*.Mask")
          (padstack (mode front_inner_back)))))`;

    const result = inspectPcbPadstackGeometry(board);
    expect(result.requiresNativePreview).toBe(true);
    expect(result.padCount).toBe(1);
    expect(result.padModes).toEqual(['front_inner_back']);
    expect(result.affectedLayers).toEqual(['*.Cu']);
    expect(result.malformedCount).toBe(0);
  });

  it('tracks via padstacks separately from pad padstacks', () => {
    const board = `(kicad_pcb (version 20260201)
      (footprint "U1"
        (pad "1" thru_hole circle (at 0 0) (size 1 1) (drill 0.4) (layers "*.Cu")
          (padstack (mode custom) (layer "In1.Cu" (shape oval) (size 1.2 1.6)))))
      (via (at 5 5) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu")
        (padstack (mode front_inner_back) (layer "In2.Cu" (shape circle) (size 1.0 1.0))))
      (via (at 8 5) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu")
        (padstack (mode custom) (layer "B.Cu" (shape circle) (size 1.2 1.2))))
      (via (at 12 5) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu")
        (padstack (mode normal))))`;

    const result = inspectPcbPadstackGeometry(board);
    expect(result.requiresNativePreview).toBe(true);
    expect(result.padCount).toBe(1);
    expect(result.padModes).toEqual(['custom']);
    expect(result.viaCount).toBe(2);
    expect(result.viaModes).toEqual(['custom', 'front_inner_back']);
    expect(result.malformedCount).toBe(0);
    expect(result.affectedLayers).toEqual(['B.Cu', 'In1.Cu', 'In2.Cu']);
    expect(result.summary).toContain(
      '1 pad with layer-dependent padstack geometry (custom)'
    );
    expect(result.summary).toContain(
      '2 vias with layer-dependent padstack geometry (custom, front_inner_back)'
    );
  });

  it('flags malformed or incomplete padstack definitions instead of assuming support', () => {
    const cases = [
      // Unclosed padstack list
      `(kicad_pcb (footprint "FP" (pad "1" thru_hole circle (padstack (mode custom`,
      // Unknown mode value
      `(kicad_pcb (footprint "FP" (pad "1" thru_hole circle (padstack (mode experimental)))))`,
      // Empty padstack expression
      `(kicad_pcb (footprint "FP" (pad "1" thru_hole circle (padstack))))`,
      // Malformed layer entry (missing quoted string)
      `(kicad_pcb (via (at 0 0) (padstack (mode custom) (layer ))))`,
      // Excessive nesting inside padstack
      `(kicad_pcb (via (at 0 0) (padstack (mode custom) ${'('.repeat(20)}x${')'.repeat(20)})))`
    ];

    for (const board of cases) {
      const result = inspectPcbPadstackGeometry(board);
      expect(result.requiresNativePreview).toBe(true);
      expect(result.malformedCount).toBeGreaterThan(0);
      expect(result.summary).toContain(
        'malformed or incomplete padstack definition'
      );
      expect(result.summary).not.toContain('Interactive render is disabled');
    }
  });

  it('ignores padstack text inside comments, quoted strings, and non-PCB inputs', () => {
    const commentedAndQuoted = `(kicad_pcb (version 20250114)
      ; (footprint "X" (pad "1" thru_hole circle (padstack (mode custom))))
      # (via (at 0 0) (padstack (mode front_inner_back)))
      (gr_text "(padstack (mode custom) (layer \\"In1.Cu\\"))" (at 0 0))
      (footprint "FP"
        (property "Note" "(padstack (mode custom))")
        (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu"))))`;

    expect(
      inspectPcbPadstackGeometry(commentedAndQuoted).requiresNativePreview
    ).toBe(false);
    expect(inspectPcbPadstackGeometry('').requiresNativePreview).toBe(false);
    expect(
      inspectPcbPadstackGeometry('(kicad_sch (symbol "R1"))')
        .requiresNativePreview
    ).toBe(false);
  });

  it('summarizes overflow layers, flags duplicate modes and truncated vias, and reads unquoted copper layers', () => {
    const manyLayers = Array.from(
      { length: 10 },
      (_, idx) => `(layer "In${idx + 1}.Cu" (shape circle) (size 1 1))`
    ).join(' ');
    const overflowBoard = `(kicad_pcb (version 20260201)
      (footprint "U1"
        (pad "1" thru_hole circle (at 0 0) (size 1 1) (drill 0.4) (layers "*.Cu")
          (padstack (mode custom) ${manyLayers}))))`;
    const overflowResult = inspectPcbPadstackGeometry(overflowBoard);
    expect(overflowResult.affectedLayers).toHaveLength(10);
    expect(overflowResult.summary).toContain('(+2 more)');

    const duplicateModeBoard = `(kicad_pcb (version 20260201)
      (via (at 0 0) (padstack (mode custom) (mode front_inner_back))))`;
    expect(inspectPcbPadstackGeometry(duplicateModeBoard).malformedCount).toBe(
      1
    );

    const unquotedLayersBoard = `(kicad_pcb (version 20260201)
      (via (at 0 0) (size 0.8) (drill 0.4) (layers F.Cu B.Cu)
        (padstack (mode front_inner_back))))`;
    expect(
      inspectPcbPadstackGeometry(unquotedLayersBoard).affectedLayers
    ).toEqual(['B.Cu', 'F.Cu']);

    const truncatedVia = `(kicad_pcb (version 20260201) (via (at 0 0) (padstack (mode custom`;
    expect(inspectPcbPadstackGeometry(truncatedVia).malformedCount).toBe(1);
  });
});
