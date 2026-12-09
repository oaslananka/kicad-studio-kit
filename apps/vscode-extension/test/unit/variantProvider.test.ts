import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { VariantProvider } from '../../src/variants/variantProvider';
import { window, workspace } from './vscodeMock';

describe('VariantProvider', () => {
  let tempDir: string;
  let projectFile: string;
  const originalFolders = workspace.workspaceFolders;

  beforeEach(() => {
    jest.clearAllMocks();
    (window.showQuickPick as jest.Mock).mockReset();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kicadstudio-variants-'));
    projectFile = path.join(tempDir, 'variants.kicad_pro');
    fs.writeFileSync(
      projectFile,
      JSON.stringify(
        {
          activeVariant: 'Default',
          variants: [
            {
              name: 'Default',
              isDefault: true,
              componentOverrides: []
            },
            {
              name: 'No-RF',
              isDefault: false,
              componentOverrides: [
                {
                  reference: 'U7',
                  enabled: false,
                  valueOverride: 'DNP'
                }
              ]
            }
          ]
        },
        null,
        2
      ),
      'utf8'
    );

    workspace.workspaceFolders = [{ uri: vscode.Uri.file(tempDir) }] as never;
    (window.createWebviewPanel as jest.Mock).mockReturnValue({
      webview: {
        html: ''
      },
      dispose: jest.fn()
    });
  });

  afterEach(() => {
    workspace.workspaceFolders = originalFolders;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('loads variants from a KiCad 10 project file', async () => {
    const provider = new VariantProvider();
    const variants = await provider.getChildren();

    expect(variants).toHaveLength(2);
    expect(provider.getActiveVariantName()).resolves.toBe('Default');

    const firstVariant = variants[0];
    if (!firstVariant || !('componentOverrides' in firstVariant)) {
      throw new Error('Expected the first item to be a KiCad variant.');
    }
    expect(firstVariant.name).toBe('Default');

    const secondVariant = variants[1];
    if (!secondVariant || !('componentOverrides' in secondVariant)) {
      throw new Error('Expected the second item to be a KiCad variant.');
    }
    expect(secondVariant.componentOverrides).toHaveLength(1);
  });

  it('creates a new variant entry', async () => {
    const provider = new VariantProvider();
    (window.showInputBox as jest.Mock).mockResolvedValue('Assembly-B');

    await provider.createVariant();

    const saved = JSON.parse(fs.readFileSync(projectFile, 'utf8')) as {
      variants: Array<{ name: string }>;
    };
    expect(saved.variants.map((item) => item.name)).toContain('Assembly-B');
  });

  it('updates the active variant in the project file', async () => {
    const provider = new VariantProvider();

    await provider.setActive({
      name: 'No-RF',
      isDefault: false,
      componentOverrides: []
    });

    const saved = JSON.parse(fs.readFileSync(projectFile, 'utf8')) as {
      activeVariant: string;
      variants: Array<{ name: string; isDefault: boolean }>;
    };
    expect(saved.activeVariant).toBe('No-RF');
    expect(window.showQuickPick).not.toHaveBeenCalled();
    expect(
      saved.variants.find((item) => item.name === 'No-RF')?.isDefault
    ).toBe(true);
    expect(
      saved.variants.find((item) => item.name === 'Default')?.isDefault
    ).toBe(false);
  });

  it('opens a variant chooser when invoked from the command palette without a tree item', async () => {
    const provider = new VariantProvider();
    (window.showQuickPick as jest.Mock).mockResolvedValueOnce('No-RF');

    // The command palette supplies no tree-item argument.
    await provider.setActive();

    expect(window.showQuickPick).toHaveBeenCalledWith(
      ['Default', 'No-RF'],
      expect.objectContaining({ title: 'Set active KiCad variant' })
    );
    const saved = JSON.parse(fs.readFileSync(projectFile, 'utf8')) as {
      activeVariant: string;
    };
    expect(saved.activeVariant).toBe('No-RF');
  });

  it('does not change active variant if the command palette chooser is cancelled', async () => {
    const provider = new VariantProvider();
    const before = fs.readFileSync(projectFile, 'utf8');
    (window.showQuickPick as jest.Mock).mockResolvedValueOnce(undefined);

    await provider.setActive();

    expect(fs.readFileSync(projectFile, 'utf8')).toBe(before);
  });

  it('ignores a stale variant selection without modifying the project', async () => {
    const provider = new VariantProvider();
    const before = fs.readFileSync(projectFile, 'utf8');
    (window.showQuickPick as jest.Mock).mockResolvedValueOnce('Missing');

    await provider.setActive();

    expect(fs.readFileSync(projectFile, 'utf8')).toBe(before);
  });

  it('syncs the active variant to MCP when a client is provided', async () => {
    const mcpAdapter = {
      testConnection: jest.fn().mockResolvedValue({ connected: true }),
      setActiveVariant: jest.fn().mockResolvedValue(undefined)
    };
    const provider = new VariantProvider(mcpAdapter as never);

    await provider.setActive({
      name: 'No-RF',
      isDefault: false,
      componentOverrides: []
    });

    expect(mcpAdapter.setActiveVariant).toHaveBeenCalledWith('No-RF');
  });

  it('keeps variant switching local when MCP is disconnected or throws', async () => {
    const disconnectedClient = {
      testConnection: jest.fn().mockResolvedValue({ connected: false }),
      setActiveVariant: jest.fn()
    };
    const disconnectedProvider = new VariantProvider(
      disconnectedClient as never
    );

    await disconnectedProvider.setActive({
      name: 'No-RF',
      isDefault: false,
      componentOverrides: []
    });

    expect(disconnectedClient.setActiveVariant).not.toHaveBeenCalled();

    const throwingClient = {
      testConnection: jest.fn().mockRejectedValue(new Error('offline')),
      setActiveVariant: jest.fn()
    };
    const throwingProvider = new VariantProvider(throwingClient as never);

    await expect(
      throwingProvider.setActive({
        name: 'Default',
        isDefault: false,
        componentOverrides: []
      })
    ).resolves.toBeUndefined();
    expect(throwingClient.setActiveVariant).not.toHaveBeenCalled();
  });

  it('builds tree items for variants and override rows', async () => {
    const provider = new VariantProvider();
    const [firstVariant] = await provider.getChildren();
    if (!firstVariant || !('componentOverrides' in firstVariant)) {
      throw new Error('Expected a variant item.');
    }

    const variantTreeItem = provider.getTreeItem(firstVariant);
    expect(variantTreeItem.label).toBe('Default');
    expect(variantTreeItem.contextValue).toBe('variant-default');

    const overrides = await provider.getChildren({
      name: 'No-RF',
      isDefault: false,
      componentOverrides: [
        {
          reference: 'U7',
          enabled: false,
          valueOverride: 'DNP',
          footprintOverride: 'Connector:TestPoint'
        }
      ]
    });
    const [override] = overrides;
    if (!override || 'componentOverrides' in override) {
      throw new Error('Expected a variant override item.');
    }

    const overrideTreeItem = provider.getTreeItem(override);
    expect(overrideTreeItem.label).toBe('U7');
    expect(overrideTreeItem.description).toContain('disabled');
    expect(overrideTreeItem.description).toContain('value=DNP');
    expect(overrideTreeItem.description).toContain(
      'footprint=Connector:TestPoint'
    );
  });

  it('reserves expandable variant rows for disclosure rather than changing active variant', () => {
    const provider = new VariantProvider();
    const expandable = provider.getTreeItem({
      name: 'Assembly-A',
      isDefault: false,
      componentOverrides: [{ reference: 'R1', enabled: false }]
    });
    const leaf = provider.getTreeItem({
      name: 'Default',
      isDefault: true,
      componentOverrides: []
    });

    expect(expandable.collapsibleState).toBe(
      vscode.TreeItemCollapsibleState.Expanded
    );
    expect(expandable.command).toBeUndefined();
    expect(expandable.tooltip).toMatch(/expand/i);
    expect(leaf.command).toBeUndefined();
    expect(expandable.contextValue).toBe('variant');
    expect(leaf.contextValue).toBe('variant-default');
  });

  it('exposes explicit Set Active Variant actions on variant tree rows', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')
    ) as {
      contributes: {
        menus: Record<
          string,
          Array<{ command: string; when: string; group: string }>
        >;
        commands: Array<{ command: string; icon?: string }>;
      };
    };
    const action = manifest.contributes.menus['view/item/context']?.find(
      (entry) => entry.command === 'kicadstudio.variant.setActive'
    );
    expect(action?.when).toContain('view == kicadstudio.variants');
    expect(action?.when).toContain('viewItem');
    expect(action?.when).toContain('kicadstudio.workspaceTrusted');
    expect(action?.group).toMatch(/^inline/);
    expect(
      manifest.contributes.commands.find(
        (entry) => entry.command === 'kicadstudio.variant.setActive'
      )?.icon
    ).toBe('$(check)');
  });

  it('shows a helpful message when comparing BOMs without enough variants', async () => {
    fs.writeFileSync(
      projectFile,
      JSON.stringify(
        {
          activeVariant: 'Only',
          variants: [{ name: 'Only', isDefault: true, componentOverrides: [] }]
        },
        null,
        2
      ),
      'utf8'
    );
    const provider = new VariantProvider();

    await provider.diffBom();

    expect(window.showInformationMessage).toHaveBeenCalledWith(
      'At least two variants are required to compare BOM differences.'
    );
  });

  it('compares two variants and reports BOM override differences', async () => {
    const provider = new VariantProvider();
    (window.showQuickPick as jest.Mock)
      .mockResolvedValueOnce('Default')
      .mockResolvedValueOnce('No-RF');

    await provider.diffBom();

    expect(window.createWebviewPanel).toHaveBeenCalledWith(
      'kicadstudio.variantBomDiff',
      expect.stringContaining('Default -> No-RF'),
      vscode.ViewColumn.Beside,
      expect.objectContaining({
        enableScripts: false,
        localResourceRoots: []
      })
    );
  });

  it('describes introduced target overrides without claiming DNP parts were added', async () => {
    fs.writeFileSync(
      projectFile,
      JSON.stringify({
        variants: [
          { name: 'Default', isDefault: true, componentOverrides: [] },
          {
            name: 'QA Lite',
            isDefault: false,
            componentOverrides: [
              { reference: 'R1', enabled: false },
              { reference: 'C1', enabled: true, valueOverride: 'QA-100nF' }
            ]
          }
        ]
      }),
      'utf8'
    );
    const provider = new VariantProvider();
    (window.showQuickPick as jest.Mock)
      .mockResolvedValueOnce('Default')
      .mockResolvedValueOnce('QA Lite');

    await provider.diffBom();

    const html = (
      (window.createWebviewPanel as jest.Mock).mock.results.at(-1)?.value as {
        webview: { html: string };
      }
    ).webview.html;
    expect(html).toContain('R1: override added in target (disabled / DNP)');
    expect(html).toContain('C1: override added in target (value=QA-100nF)');
    expect(html).not.toContain('Added in target: R1');
    expect(html).toContain(
      'This compares saved variant overrides, not the generated KiCad BOM.'
    );
  });

  it('explains removed target overrides and escapes user supplied values', async () => {
    fs.writeFileSync(
      projectFile,
      JSON.stringify({
        variants: [
          {
            name: 'QA Lite',
            isDefault: true,
            componentOverrides: [
              { reference: 'R1', enabled: false },
              {
                reference: 'C1',
                enabled: true,
                valueOverride: '<img src=x onerror=alert(1)>'
              }
            ]
          },
          { name: 'Default', isDefault: false, componentOverrides: [] }
        ]
      }),
      'utf8'
    );
    const provider = new VariantProvider();
    (window.showQuickPick as jest.Mock)
      .mockResolvedValueOnce('QA Lite')
      .mockResolvedValueOnce('Default');

    await provider.diffBom();

    const html = (
      (window.createWebviewPanel as jest.Mock).mock.results.at(-1)?.value as {
        webview: { html: string };
      }
    ).webview.html;
    expect(html).toContain(
      'R1: override removed from target (was disabled / DNP)'
    );
    expect(html).toContain(
      'C1: override removed from target (was value=&lt;img src=x onerror=alert(1)&gt;)'
    );
    expect(html).not.toContain('<img src=x onerror=');
  });

  it('reports when selected variants have no BOM override differences', async () => {
    fs.writeFileSync(
      projectFile,
      JSON.stringify(
        {
          variants: [
            {
              name: 'Assembly-A',
              isDefault: true,
              componentOverrides: [{ reference: 'R1', enabled: true }]
            },
            {
              name: 'Assembly-B',
              isDefault: false,
              componentOverrides: [{ reference: 'R1', enabled: true }]
            }
          ]
        },
        null,
        2
      ),
      'utf8'
    );
    const provider = new VariantProvider();
    (window.showQuickPick as jest.Mock)
      .mockResolvedValueOnce('Assembly-A')
      .mockResolvedValueOnce('Assembly-B');

    await provider.diffBom();

    const panel = (window.createWebviewPanel as jest.Mock).mock.results.at(-1)
      ?.value as { webview: { html: string } };
    expect(panel.webview.html).toContain(
      'No component-level BOM differences were found.'
    );
    expect(panel.webview.html).toContain("default-src 'none'");
  });

  it('normalizes design_variants when no explicit default is stored', async () => {
    fs.writeFileSync(
      projectFile,
      JSON.stringify(
        {
          design_variants: [
            {
              name: 'Assembly-A',
              overrides: [
                {
                  reference: 'R1',
                  enabled: true,
                  value: '4k7',
                  footprint: 'Resistor_SMD:R_0603_1608Metric'
                }
              ]
            }
          ]
        },
        null,
        2
      ),
      'utf8'
    );
    const provider = new VariantProvider();

    const [variant] = await provider.getChildren();
    if (!variant || !('componentOverrides' in variant)) {
      throw new Error('Expected a normalized design variant item.');
    }

    expect(variant.isDefault).toBe(true);
    expect(variant.componentOverrides[0]?.valueOverride).toBe('4k7');
    expect(variant.componentOverrides[0]?.footprintOverride).toBe(
      'Resistor_SMD:R_0603_1608Metric'
    );
  });

  it('normalizes KiCad 10 variants component arrays', async () => {
    fs.writeFileSync(
      projectFile,
      JSON.stringify(
        {
          activeVariant: 'Production',
          variants: [
            {
              name: 'Production',
              components: [
                {
                  reference: 'R1',
                  included: true,
                  value: '10k',
                  footprint: 'Resistor_SMD:R_0603_1608Metric'
                },
                {
                  ref: 'J1',
                  dnp: true
                }
              ]
            }
          ]
        },
        null,
        2
      ),
      'utf8'
    );
    const provider = new VariantProvider();

    const [variant] = await provider.getChildren();
    if (!variant || !('componentOverrides' in variant)) {
      throw new Error('Expected a normalized variant item.');
    }

    expect(variant.isDefault).toBe(true);
    expect(variant.components).toEqual([
      expect.objectContaining({ reference: 'R1', included: true }),
      expect.objectContaining({ reference: 'J1', included: false })
    ]);
  });

  it('returns no children for a leaf override item', async () => {
    const provider = new VariantProvider();

    const children = await provider.getChildren({
      reference: 'R1',
      enabled: true
    });

    expect(children).toEqual([]);
  });

  it('lists variants and looks them up by name', async () => {
    const provider = new VariantProvider();

    await expect(provider.listVariants()).resolves.toHaveLength(2);
    await expect(provider.getVariantByName('No-RF')).resolves.toEqual(
      expect.objectContaining({ name: 'No-RF' })
    );
  });

  it('falls back to a synthetic Default variant when the project has none yet', async () => {
    fs.writeFileSync(projectFile, JSON.stringify({}, null, 2), 'utf8');
    const provider = new VariantProvider();

    const [state] = await provider.getChildren();
    expect(provider.getTreeItem(state as never)).toMatchObject({
      label: 'No variants configured',
      description: 'Create assembly variant'
    });

    await expect(provider.listVariants()).resolves.toEqual([
      expect.objectContaining({ name: 'Default', isDefault: true })
    ]);
  });

  it('renders a project prerequisite state and does not prompt when no project file exists', async () => {
    workspace.workspaceFolders = [];
    const provider = new VariantProvider();

    const [state] = await provider.getChildren();
    expect(provider.getTreeItem(state as never)).toMatchObject({
      label: 'No KiCad project file',
      description: 'Open a .kicad_pro project'
    });
    await provider.createVariant();

    expect(window.showInputBox).not.toHaveBeenCalled();
  });

  it('falls back to Default when the project file cannot be parsed', async () => {
    fs.writeFileSync(projectFile, '{ invalid json', 'utf8');
    const provider = new VariantProvider();

    const [state] = await provider.getChildren();
    expect(provider.getTreeItem(state as never)).toMatchObject({
      label: 'No variants configured',
      description: 'Create assembly variant'
    });

    await expect(provider.listVariants()).resolves.toEqual([
      expect.objectContaining({ name: 'Default', isDefault: true })
    ]);
  });

  it('does not create a variant when the input is blank', async () => {
    const provider = new VariantProvider();
    const before = fs.readFileSync(projectFile, 'utf8');
    (window.showInputBox as jest.Mock).mockResolvedValue('   ');

    await provider.createVariant();

    expect(fs.readFileSync(projectFile, 'utf8')).toBe(before);
  });

  it('stops BOM comparison when the user cancels a quick pick', async () => {
    const provider = new VariantProvider();
    (window.showQuickPick as jest.Mock).mockResolvedValue(undefined);

    await provider.diffBom();

    expect(window.showInformationMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('Variant BOM diff'),
      { modal: true }
    );
  });
});
