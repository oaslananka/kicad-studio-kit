import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SchematicEditorProvider } from '../../src/providers/schematicEditorProvider';
import { PcbEditorProvider } from '../../src/providers/pcbEditorProvider';
import { ViewerStateStore } from '../../src/state/stateStores';
import type { ViewerState } from '../../src/types';
import {
  __setConfiguration,
  createExtensionContextMock,
  window,
  workspace
} from './vscodeMock';

type ProviderCtor = new (
  context: vscode.ExtensionContext,
  svgFallbackProvider?: (uri: vscode.Uri) => Promise<string | undefined>
) => {
  resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void>;
  dispose(): void;
  getViewerState(uri: vscode.Uri): ViewerState | undefined;
};

function createPanel() {
  const webview = {
    html: '',
    cspSource: 'vscode-resource:',
    options: undefined,
    postMessage: jest.fn().mockResolvedValue(true),
    onDidReceiveMessage: jest.fn((callback: (message: unknown) => void) => {
      (
        webview as { receiveMessage?: (message: unknown) => void }
      ).receiveMessage = callback;
      return { dispose: jest.fn() };
    }),
    asWebviewUri: jest.fn((value) => value)
  };

  let disposeCallback: (() => void) | undefined;
  let viewStateCallback:
    ((event: { webviewPanel: unknown }) => void) | undefined;
  const panel = {
    webview,
    onDidDispose: jest.fn((callback: () => void) => {
      disposeCallback = callback;
      return { dispose: jest.fn() };
    }),
    onDidChangeViewState: jest.fn(
      (callback: (event: { webviewPanel: unknown }) => void) => {
        viewStateCallback = callback;
        return { dispose: jest.fn() };
      }
    ),
    visible: true,
    reveal: jest.fn(),
    fireViewState: () => viewStateCallback?.({ webviewPanel: panel }),
    fireDispose: () => disposeCallback?.(),
    fireMessage: (message: unknown) =>
      (
        webview as { receiveMessage?: (message: unknown) => unknown }
      ).receiveMessage?.(message)
  };

  return panel;
}

describe.each([
  [
    'schematic',
    SchematicEditorProvider,
    '.kicad_sch',
    '(kicad_sch (symbol "R1"))'
  ],
  ['pcb', PcbEditorProvider, '.kicad_pcb', '(kicad_pcb (footprint "R1"))']
])('%s viewer provider', (_label, Provider, extension, sourceText) => {
  const ContextProvider = Provider as ProviderCtor;
  let tempFile: string;

  beforeEach(() => {
    jest.useFakeTimers();
    __setConfiguration({
      'kicadstudio.viewer.autoRefresh': true
    });
    tempFile = path.join(os.tmpdir(), `kicadstudio-${Date.now()}${extension}`);
    fs.writeFileSync(tempFile, sourceText, 'utf8');
    (workspace.fs.readFile as jest.Mock).mockReset();
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(sourceText, 'utf8')
    );
    (workspace.fs.stat as jest.Mock).mockReset();
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(sourceText),
      ctime: 0,
      mtime: 0,
      type: 1
    });
    (workspace.fs.writeFile as jest.Mock).mockReset();
    (window.showSaveDialog as jest.Mock).mockReset();
    (window.showErrorMessage as jest.Mock).mockReset();
    (workspace.onDidSaveTextDocument as jest.Mock).mockClear();
    (workspace.createFileSystemWatcher as jest.Mock).mockReset();
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    workspace.textDocuments.length = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
    fs.rmSync(tempFile, { force: true });
  });

  it('writes HTML on initial load', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );

    expect(panel.webview.html).toContain('Opening interactive renderer...');
    expect(panel.webview.html).toContain('kicanvas-source');
  });

  if (_label === 'schematic') {
    it('opens only a child sheet verified against fresh source and within its workspace', async () => {
      const sandbox = fs.mkdtempSync(
        path.join(os.tmpdir(), 'studio-sheet-nav-')
      );
      const root = path.join(sandbox, 'main.kicad_sch');
      const sub = path.join(sandbox, 'sch', 'child.kicad_sch');
      fs.mkdirSync(path.dirname(sub), { recursive: true });
      const sheetSource = (sheetFile: string) =>
        '(kicad_sch\n  (sheet (uuid "de01c523-a2a3-4c2e-a90f-e2a38c0e8310") ' +
        '(property "Sheetname" "Child") (property "Sheetfile" "' +
        sheetFile +
        '"))\n)';
      fs.writeFileSync(root, sheetSource('sch/child.kicad_sch'), 'utf8');
      fs.writeFileSync(sub, '(kicad_sch)', 'utf8');
      const folderSpy = jest
        .spyOn(vscode.workspace, 'getWorkspaceFolder')
        .mockReturnValue({
          uri: vscode.Uri.file(sandbox)
        } as vscode.WorkspaceFolder);
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext
      );
      const panel = createPanel();
      try {
        await provider.resolveCustomEditor(
          { uri: vscode.Uri.file(root) } as vscode.CustomDocument,
          panel as unknown as vscode.WebviewPanel
        );
        (vscode.commands.executeCommand as jest.Mock).mockClear();
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: 'sch/child.kicad_sch' }
        });
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
          'vscode.openWith',
          expect.objectContaining({ fsPath: await fs.promises.realpath(sub) }),
          'kicadstudio.schematicViewer'
        );
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'sheetOpenResult',
          payload: expect.objectContaining({ ok: true })
        });
        (vscode.commands.executeCommand as jest.Mock).mockClear();
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: '../outside.kicad_sch' }
        });
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'sheetOpenResult',
          payload: expect.objectContaining({ ok: false })
        });
        fs.unlinkSync(sub);
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: 'sch/child.kicad_sch' }
        });
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'sheetOpenResult',
          payload: expect.objectContaining({ ok: false })
        });

        // Negative cases prove the view cannot request arbitrary files
        // even with a hand-crafted webview message.
        await panel.fireMessage({ type: 'openSchematicSheet', payload: {} });
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: 'x'.repeat(257) }
        });
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: 'sch/missing.kicad_sch' }
        });
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();

        fs.writeFileSync(root, sheetSource('sch/unexpected.txt'), 'utf8');
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: 'sch/unexpected.txt' }
        });
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();

        const outside = path.join(
          path.dirname(sandbox),
          path.basename(sandbox) + '-outside.kicad_sch'
        );
        try {
          fs.writeFileSync(outside, '(kicad_sch)', 'utf8');
          fs.writeFileSync(
            root,
            sheetSource('../' + path.basename(outside)),
            'utf8'
          );
          await panel.fireMessage({
            type: 'openSchematicSheet',
            payload: { id: '../' + path.basename(outside) }
          });
          expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
        } finally {
          fs.rmSync(outside, { force: true });
        }

        fs.writeFileSync(root, sheetSource('sch/folder.kicad_sch'), 'utf8');
        fs.mkdirSync(path.join(sandbox, 'sch', 'folder.kicad_sch'));
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: 'sch/folder.kicad_sch' }
        });
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();

        // No workspace folder is a valid standalone editor context.
        fs.writeFileSync(root, sheetSource('sch/child.kicad_sch'), 'utf8');
        fs.writeFileSync(sub, '(kicad_sch)', 'utf8');
        folderSpy.mockReturnValue(undefined);
        await panel.fireMessage({
          type: 'openSchematicSheet',
          payload: { id: 'sch/child.kicad_sch' }
        });
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
          'vscode.openWith',
          expect.objectContaining({ fsPath: await fs.promises.realpath(sub) }),
          'kicadstudio.schematicViewer'
        );
      } finally {
        provider.dispose();
        folderSpy.mockRestore();
        fs.rmSync(sandbox, { force: true, recursive: true });
      }
    });
  }

  if (_label === 'schematic') {
    it('routes BOM reference focusing to the graphical viewer after it is ready', async () => {
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext
      );
      const panel = createPanel();
      const uri = vscode.Uri.file(tempFile);
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      const visual = provider as unknown as {
        focusReference(
          resource: vscode.Uri,
          reference: string
        ): Promise<boolean>;
      };
      expect(await visual.focusReference(uri, 'R1')).toBe(true);
      expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'focusReference' })
      );
      await panel.fireMessage({
        type: 'ready',
        payload: { fileName: path.basename(tempFile) }
      });
      expect(panel.webview.postMessage).toHaveBeenCalledWith({
        type: 'focusReference',
        payload: { reference: 'R1' }
      });
      expect(panel.reveal).toHaveBeenCalled();
      provider.dispose();
    });
  }

  if (_label === 'schematic') {
    it('rejects unknown viewers and invalid BOM reference focus requests', async () => {
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext
      );
      const uri = vscode.Uri.file(tempFile);
      const visual = provider as unknown as {
        focusReference(
          resource: vscode.Uri,
          reference: string
        ): Promise<boolean>;
      };

      // No graphical viewer is open: callers must be allowed to use a fallback.
      expect(await visual.focusReference(uri, 'R1')).toBe(false);

      const panel = createPanel();
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      for (const reference of ['', '  ', 'R'.repeat(129)]) {
        expect(await visual.focusReference(uri, reference)).toBe(false);
      }
      expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'focusReference' })
      );

      panel.fireDispose();
      expect(await visual.focusReference(uri, 'R1')).toBe(false);
      provider.dispose();
    });

    it('focuses an already loaded schematic even when its panel was hidden', async () => {
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext
      );
      const uri = vscode.Uri.file(tempFile);
      const panel = createPanel();
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      await panel.fireMessage({
        type: 'ready',
        payload: { fileName: path.basename(tempFile) }
      });
      panel.visible = false;
      const visual = provider as unknown as {
        focusReference(
          resource: vscode.Uri,
          reference: string
        ): Promise<boolean>;
      };

      expect(await visual.focusReference(uri, 'R5')).toBe(true);
      expect(panel.reveal).toHaveBeenCalled();
      expect(panel.webview.postMessage).toHaveBeenCalledWith({
        type: 'focusReference',
        payload: { reference: 'R5' }
      });
      panel.fireDispose();
      provider.dispose();
    });
  }

  if (_label === 'pcb') {
    it('allows only trusted, validated native copper requests from a full viewer', async () => {
      const fallback = jest.fn(async (_resource: vscode.Uri, layer?: string) =>
        layer === 'In2.Cu'
          ? '<svg><desc>Image generated by PCBNEW</desc></svg>'
          : undefined
      );
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext,
        fallback
      );
      const panel = createPanel();
      const uri = vscode.Uri.file(tempFile);
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      try {
        await panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'valid', layer: 'In2.Cu' }
        });
        expect(fallback).toHaveBeenCalledWith(uri, 'In2.Cu', undefined, false);
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerSvg',
          payload: {
            requestId: 'valid',
            svg: '<svg><desc>Image generated by PCBNEW</desc></svg>'
          }
        });
        // Outer copper is a first-class source-truth option, not an
        // inner-layer-only command or a fabricated KiCanvas fill.
        for (const layer of ['F.Cu', 'B.Cu']) {
          fallback.mockClear();
          fallback.mockResolvedValueOnce(
            '<svg><desc>Image generated by PCBNEW</desc></svg>'
          );
          await panel.fireMessage({
            type: 'requestNativeInnerLayer',
            payload: { requestId: 'outer-' + layer, layer }
          });
          expect(fallback).toHaveBeenCalledWith(uri, layer, undefined, false);
          expect(panel.webview.postMessage).toHaveBeenCalledWith({
            type: 'nativeInnerLayerSvg',
            payload: {
              requestId: 'outer-' + layer,
              svg: '<svg><desc>Image generated by PCBNEW</desc></svg>'
            }
          });
        }
        fallback.mockClear();
        // Explicit full-original intent is only meaningful after a bounded
        // PARTIAL page has actually been loaded by this host panel.
        await panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: {
            requestId: 'original-without-page',
            layer: 'In2.Cu',
            scope: 'original'
          }
        });
        await panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: {
            requestId: 'forged-scope',
            layer: 'In2.Cu',
            scope: 'arbitrary'
          }
        });
        for (const requestId of ['original-without-page', 'forged-scope']) {
          expect(panel.webview.postMessage).toHaveBeenCalledWith({
            type: 'nativeInnerLayerUnavailable',
            payload: { requestId }
          });
        }
        expect(fallback).not.toHaveBeenCalled();
        for (const layer of ['In31.Cu', 'In2.Cu;--output']) {
          await panel.fireMessage({
            type: 'requestNativeInnerLayer',
            payload: { requestId: layer, layer }
          });
          expect(panel.webview.postMessage).toHaveBeenCalledWith({
            type: 'nativeInnerLayerUnavailable',
            payload: { requestId: layer }
          });
        }
        workspace.isTrusted = false;
        await panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'untrusted', layer: 'In2.Cu' }
        });
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'untrusted' }
        });
        expect(fallback).not.toHaveBeenCalled();
      } finally {
        workspace.isTrusted = true;
        provider.dispose();
      }
    });
  }

  if (_label === 'pcb') {
    it('serializes composite SVG exports and retains only the latest queued revision', async () => {
      const complete: Array<(svg: string) => void> = [];
      const fallback = jest.fn(
        () => new Promise<string>((resolve) => complete.push(resolve))
      );
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext,
        fallback
      );
      const panel = createPanel();
      const uri = vscode.Uri.file(tempFile);
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      const request = (requestId: string) =>
        panel.fireMessage({
          type: 'requestSvgFallback',
          payload: { requestId }
        });
      try {
        const active = request('old');
        expect(fallback).toHaveBeenCalledTimes(1);
        await panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'concurrent-layer', layer: 'F.Cu' }
        });
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'concurrent-layer' }
        });
        expect(fallback).toHaveBeenCalledTimes(1);
        await panel.fireMessage({ type: 'requestRefresh' });
        await request('middle');
        await request('latest');
        expect(fallback).toHaveBeenCalledTimes(1);
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'svgFallbackUnavailable',
          payload: { requestId: 'middle' }
        });
        complete[0]!('<svg id="old"/>');
        await jest.advanceTimersByTimeAsync(0);
        expect(fallback).toHaveBeenCalledTimes(2);
        complete[1]!('<svg id="latest"/>');
        await active;
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'svgFallbackUnavailable',
          payload: { requestId: 'old' }
        });
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'svgFallback',
          payload: { requestId: 'latest', svg: '<svg id="latest"/>' }
        });
        expect(panel.webview.postMessage).not.toHaveBeenCalledWith({
          type: 'svgFallback',
          payload: { requestId: 'old', svg: '<svg id="old"/>' }
        });
        panel.visible = false;
        await request('hidden');
        expect(fallback).toHaveBeenCalledTimes(2);
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'svgFallbackUnavailable',
          payload: { requestId: 'hidden' }
        });
      } finally {
        panel.fireDispose();
        provider.dispose();
      }
    });
  }

  if (_label === 'pcb') {
    it('rejects a full-original native plot when its source changes while KiCad runs', async () => {
      let completePlot: ((svg: string | undefined) => void) | undefined;
      const fallback = jest.fn(
        () =>
          new Promise<string | undefined>((resolve) => {
            completePlot = resolve;
          })
      );
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext,
        fallback
      );
      const panel = createPanel();
      const uri = vscode.Uri.file(tempFile);
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      const info = (provider as any).panelInfo.get(panel);
      info.partialPage = { text: '(kicad_pcb (version 1))' };
      let diskRevision = 2;
      (workspace.fs.stat as jest.Mock).mockImplementation(async () => ({
        type: 1,
        size: 512,
        mtime: diskRevision,
        ctime: 0
      }));
      try {
        const request = panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: {
            requestId: 'changed-during-full-plot',
            layer: 'In2.Cu',
            scope: 'original'
          }
        });
        // Await through the first stat probe so the source evidence
        // belongs to the original revision before simulating a writer.
        await Promise.resolve();
        await Promise.resolve();
        expect(fallback).toHaveBeenCalledWith(uri, 'In2.Cu', undefined, true);
        diskRevision = 3;
        completePlot?.('<svg id="wrong-revision"/>');
        await request;
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'changed-during-full-plot' }
        });
        expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'nativeInnerLayerSvg',
            payload: expect.objectContaining({
              requestId: 'changed-during-full-plot'
            })
          })
        );
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
      } finally {
        provider.dispose();
      }
    });
  }

  if (_label === 'pcb') {
    it('never returns a stale native SVG after a full refresh or partial-page change', async () => {
      let resolvePlot: ((svg: string | undefined) => void) | undefined;
      const fallback = jest.fn(
        () =>
          new Promise<string | undefined>((resolve) => {
            resolvePlot = resolve;
          })
      );
      const provider = new ContextProvider(
        createExtensionContextMock() as unknown as vscode.ExtensionContext,
        fallback
      );
      const panel = createPanel();
      const uri = vscode.Uri.file(tempFile);
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      try {
        const fullRequest = panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'stale-full', layer: 'In2.Cu' }
        });
        expect(fallback).toHaveBeenCalledWith(uri, 'In2.Cu', undefined, false);
        await (provider as any).refreshDocument(uri);
        resolvePlot?.('<svg id="stale-full"/>');
        await fullRequest;
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'stale-full' }
        });
        expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'nativeInnerLayerSvg',
            payload: expect.objectContaining({ requestId: 'stale-full' })
          })
        );

        // Native KiCad is deliberately delayed while the bounded source
        // and page revision advance. The old page must not be returned,
        // even if the CLI succeeded and the panel is still open.
        const info = (provider as any).panelInfo.get(panel);
        info.partialPage = { text: '(kicad_pcb (version 1))' };
        info.renderRevision += 1;
        fallback.mockClear();
        const partialRequest = panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'stale-page', layer: 'In2.Cu' }
        });
        expect(fallback).toHaveBeenCalledWith(
          uri,
          'In2.Cu',
          '(kicad_pcb (version 1))',
          false
        );
        info.partialBusy = true;
        const busyRequest = await panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'page-loading', layer: 'In2.Cu' }
        });
        void busyRequest;
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'page-loading' }
        });
        info.partialPage = { text: '(kicad_pcb (version 2))' };
        info.renderRevision += 1;
        info.partialBusy = false;
        resolvePlot?.('<svg id="stale-page"/>');
        await partialRequest;
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'stale-page' }
        });
        expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'nativeInnerLayerSvg',
            payload: expect.objectContaining({ requestId: 'stale-page' })
          })
        );
        // A new native request while the next PARTIAL page is loading
        // must never enter KiCad, even if the previous renderer has finished.
        info.partialBusy = true;
        fallback.mockClear();
        await panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'busy-without-old-plot', layer: 'In2.Cu' }
        });
        expect(fallback).not.toHaveBeenCalled();
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'busy-without-old-plot' }
        });
        info.partialBusy = false;

        // If loading starts while a plot is in progress, the completed
        // old SVG is rejected even before the new refresh is delivered.
        const pageInFlight = panel.fireMessage({
          type: 'requestNativeInnerLayer',
          payload: { requestId: 'busy-on-completion', layer: 'In2.Cu' }
        });
        info.partialBusy = true;
        resolvePlot?.('<svg id="busy-on-completion"/>');
        await pageInFlight;
        expect(panel.webview.postMessage).toHaveBeenCalledWith({
          type: 'nativeInnerLayerUnavailable',
          payload: { requestId: 'busy-on-completion' }
        });
        expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'nativeInnerLayerSvg',
            payload: expect.objectContaining({
              requestId: 'busy-on-completion'
            })
          })
        );
        info.partialBusy = false;
        expect(workspace.fs.writeFile).not.toHaveBeenCalled();
      } finally {
        provider.dispose();
      }
    });
  }

  if (_label === 'pcb') {
    it('reads bounded partial PCB geometry without writes or export privileges', async () => {
      const provider = new ContextProvider({
        extensionUri: vscode.Uri.file('/extension')
      } as vscode.ExtensionContext);
      const panel = createPanel();
      const uri = vscode.Uri.file(tempFile);
      const source = `(kicad_pcb
        (version 20250114)
        (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
        (net 0 "")
        (footprint "Test:Resistor" (layer "F.Cu") (at 10 10)
          (pad "1" smd rect (at 0 0) (net 0 ""))
        )
        (segment (start 10 10) (end 20 20) (layer "F.Cu") (net 0))
        (via (at 15 15) (layers "F.Cu" "B.Cu") (net 0))
      )`.padEnd(11 * 1024 * 1024, ' ');
      const bytes = Buffer.from(source, 'utf8');
      (workspace.fs.stat as jest.Mock).mockResolvedValue({
        size: bytes.length,
        ctime: 0,
        mtime: 2,
        type: 1
      });
      (workspace.fs.readFile as jest.Mock).mockResolvedValue(bytes);
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      expect(panel.webview.html).toContain('Metadata only');
      await panel.fireMessage({
        type: 'requestPartialPreview',
        payload: {
          action: 'start',
          bounds: { minX: 0, maxX: 50, minY: 0, maxY: 50 }
        }
      });
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'refresh',
          payload: expect.objectContaining({
            disabledReason: '',
            partialPreview: expect.objectContaining({
              warning: expect.stringContaining('PARTIAL PREVIEW'),
              omittedSourceZones: 0,
              omittedZonesByLayer: {},
              omittedZoneOutlinesInViewportByLayer: {},
              unclassifiedZoneOutlinesByLayer: {}
            })
          })
        })
      );
      expect(workspace.fs.writeFile).not.toHaveBeenCalled();
      const previousCommands = (vscode.commands.executeCommand as jest.Mock)
        .mock.calls.length;
      await panel.fireMessage({ type: 'exportSvg' });
      await panel.fireMessage({
        type: 'exportPng',
        payload: { dataUrl: 'data:image/png;base64,INVALID' }
      });
      expect(
        (vscode.commands.executeCommand as jest.Mock).mock.calls.length
      ).toBe(previousCommands);
      expect(window.showSaveDialog).not.toHaveBeenCalled();

      (panel.webview.postMessage as jest.Mock).mockClear();
      const readsBeforeInvalid = (workspace.fs.readFile as jest.Mock).mock.calls
        .length;
      await panel.fireMessage({
        type: 'requestPartialPreview',
        payload: {
          action: 'start',
          bounds: { minX: 0, maxX: 300, minY: 0, maxY: 50 }
        }
      });
      expect((workspace.fs.readFile as jest.Mock).mock.calls.length).toBe(
        readsBeforeInvalid
      );
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'partialPreviewError',
          payload: expect.objectContaining({
            message: expect.stringContaining('250 x 250')
          })
        })
      );
      expect(workspace.fs.writeFile).not.toHaveBeenCalled();
      // A normal source refresh must revoke partial-preview privileges.
      (panel.webview.postMessage as jest.Mock).mockClear();
      await (
        provider as unknown as {
          refreshDocument(uri: vscode.Uri): Promise<void>;
        }
      ).refreshDocument(uri);
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'refresh',
          payload: expect.objectContaining({ partialPreview: null })
        })
      );
      (panel.webview.postMessage as jest.Mock).mockClear();
      await panel.fireMessage({
        type: 'requestPartialPreview',
        payload: { action: 'next' }
      });
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'partialPreviewError',
          payload: expect.objectContaining({
            message: expect.stringContaining('Start a partial preview')
          })
        })
      );
      provider.dispose();
    });
  }

  if (_label === 'pcb') {
    it('blocks full-source fallback and drops stale partial images after source changes', async () => {
      const fallback = jest.fn().mockResolvedValue('<svg/>');
      const provider = new ContextProvider(
        {
          extensionUri: vscode.Uri.file('/extension')
        } as vscode.ExtensionContext,
        fallback
      );
      const panel = createPanel();
      const uri = vscode.Uri.file(tempFile);
      const source = `(kicad_pcb
        (version 20250114)
        (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
        (net 0 "")
        (footprint "Test:Resistor" (layer "F.Cu") (at 10 10))
        (segment (start 10 10) (end 20 20) (layer "F.Cu") (net 0))
      )`.padEnd(11 * 1024 * 1024, ' ');
      let revision = 2;
      (workspace.fs.stat as jest.Mock).mockImplementation(async () => ({
        size: Buffer.byteLength(source),
        ctime: 0,
        mtime: revision,
        type: 1
      }));
      (workspace.fs.readFile as jest.Mock).mockResolvedValue(
        Buffer.from(source)
      );
      await provider.resolveCustomEditor(
        { uri } as vscode.CustomDocument,
        panel as unknown as vscode.WebviewPanel
      );
      await panel.fireMessage({
        type: 'requestPartialPreview',
        payload: {
          action: 'start',
          bounds: { minX: 0, maxX: 40, minY: 0, maxY: 40 }
        }
      });
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'refresh',
          payload: expect.objectContaining({
            partialPreview: expect.objectContaining({
              warning: expect.stringContaining('PARTIAL PREVIEW'),
              omittedSourceZones: 0,
              omittedZonesByLayer: {},
              omittedZoneOutlinesInViewportByLayer: {},
              unclassifiedZoneOutlinesByLayer: {}
            })
          })
        })
      );
      (panel.webview.postMessage as jest.Mock).mockClear();
      await panel.fireMessage({
        type: 'requestSvgFallback',
        payload: { requestId: 'partial-probe' }
      });
      expect(fallback).not.toHaveBeenCalled();
      expect(panel.webview.postMessage).toHaveBeenCalledWith({
        type: 'svgFallbackUnavailable',
        payload: { requestId: 'partial-probe' }
      });
      await panel.fireMessage({
        type: 'requestNativeInnerLayer',
        payload: { requestId: 'partial-layer', layer: 'In2.Cu' }
      });
      // Only the already-authorized, server-bounded source may be passed
      // to the native CLI. It must never receive the original full board.
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(fallback).toHaveBeenCalledWith(
        uri,
        'In2.Cu',
        expect.stringContaining('(kicad_pcb'),
        false
      );
      const bounded = (fallback as jest.Mock).mock.calls[0]?.[2] as string;
      expect(Buffer.byteLength(bounded)).toBeLessThan(
        Buffer.byteLength(source)
      );
      expect(panel.webview.postMessage).toHaveBeenCalledWith({
        type: 'nativeInnerLayerSvg',
        payload: { requestId: 'partial-layer', svg: '<svg/>' }
      });
      fallback.mockClear();
      // The original copper plot must be explicitly requested, and must
      // receive NO bounded snapshot: the native service then copies the
      // complete trusted source into a disposable directory.
      await panel.fireMessage({
        type: 'requestNativeInnerLayer',
        payload: {
          requestId: 'explicit-full-original',
          layer: 'In2.Cu',
          scope: 'original'
        }
      });
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(fallback).toHaveBeenCalledWith(uri, 'In2.Cu', undefined, true);
      expect(panel.webview.postMessage).toHaveBeenCalledWith({
        type: 'nativeInnerLayerSvg',
        payload: {
          requestId: 'explicit-full-original',
          svg: '<svg/>',
          boardPageCoordinates: true
        }
      });
      fallback.mockClear();

      // Even a same-size change to the PCB invalidates its source-bound cursor.
      revision = 3;
      const changed = source.replace('Test:Resistor', 'Test:Resistox');
      expect(changed).toHaveLength(source.length);
      (workspace.fs.readFile as jest.Mock).mockResolvedValue(
        Buffer.from(changed)
      );
      (panel.webview.postMessage as jest.Mock).mockClear();
      await panel.fireMessage({
        type: 'requestPartialPreview',
        payload: { action: 'next' }
      });
      const messages = (panel.webview.postMessage as jest.Mock).mock.calls.map(
        ([message]) =>
          message as { type: string; payload?: Record<string, unknown> }
      );
      expect(messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'refresh',
            payload: expect.objectContaining({ partialPreview: null })
          }),
          expect.objectContaining({
            type: 'partialPreviewError',
            payload: expect.objectContaining({
              message: expect.stringContaining('Preview continuation is stale')
            })
          })
        ])
      );
      expect(workspace.fs.writeFile).not.toHaveBeenCalled();
      provider.dispose();
    });
  }

  it('rejects malformed source-area coordinates while retaining safe webview selections', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );

    const complete = { x1: 12, y1: 24, x2: 42, y2: 64 };
    for (const invalidCoordinate of ['x1', 'y1', 'x2', 'y2'] as const) {
      await panel.fireMessage({
        type: 'selectionChanged',
        payload: {
          selectedReference: 'R1',
          selectedArea: { ...complete, [invalidCoordinate]: 'invalid' },
          activeLayers: ['F.Cu', 42, 'B.Cu']
        }
      });
      expect(provider.getViewerState(uri)).toEqual(
        expect.objectContaining({
          selectedReference: 'R1',
          activeLayers: ['F.Cu', 'B.Cu']
        })
      );
      expect(provider.getViewerState(uri)?.selectedArea).toBeUndefined();
    }

    await panel.fireMessage({
      type: 'selectionChanged',
      payload: {
        selectedReference: 'R2',
        selectedArea: complete,
        activeLayers: ['F.Cu', 'B.Cu']
      }
    });
    expect(provider.getViewerState(uri)).toEqual(
      expect.objectContaining({
        selectedReference: 'R2',
        selectedArea: complete,
        activeLayers: ['F.Cu', 'B.Cu']
      })
    );

    // A malformed selection event must not wipe the last verified selection.
    await panel.fireMessage({ type: 'selectionChanged', payload: null });
    expect(provider.getViewerState(uri)).toEqual(
      expect.objectContaining({
        selectedReference: 'R2',
        selectedArea: complete,
        activeLayers: ['F.Cu', 'B.Cu']
      })
    );

    await panel.fireMessage({
      type: 'viewerState',
      payload: {
        zoom: 2,
        grid: false,
        theme: 'dark',
        selectedSheet: '/design/connector',
        selectedArea: complete,
        activeLayers: ['F.Cu', 'B.Cu'],
        toolsPanelCollapsed: true,
        focusedLayer: 'B.Cu'
      }
    });
    expect(provider.getViewerState(uri)).toEqual(
      expect.objectContaining({
        zoom: 2,
        selectedSheet: '/design/connector',
        selectedArea: complete,
        toolsPanelCollapsed: true,
        activeLayers: ['F.Cu', 'B.Cu']
      })
    );
    provider.dispose();
  });

  it('watches open viewer files only and disposes the watcher when the last panel closes (#849)', async () => {
    const watcher = {
      onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    };
    (workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    expect(workspace.createFileSystemWatcher).not.toHaveBeenCalled();
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;
    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    expect(workspace.createFileSystemWatcher).toHaveBeenCalledWith(
      expect.objectContaining({ pattern: path.basename(tempFile) })
    );
    panel.fireDispose();
    expect(watcher.dispose).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('delivers changed bytes even when the size and mtime are identical (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const next = sourceText.replace('R1', 'R9');
    expect(Buffer.byteLength(next)).toBe(Buffer.byteLength(sourceText));
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    (provider as any).externalFileChanged(uri);
    await jest.advanceTimersByTimeAsync(800);
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(next).toString('base64')
        })
      })
    );
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(2);
    (provider as any).externalFileChanged(uri);
    await jest.advanceTimersByTimeAsync(800);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(3);
    provider.dispose();
  });

  it('does not deliver a queued automatic refresh after auto-refresh is disabled', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    try {
      // A delayed watcher notification can enqueue work just before the
      // configuration changes, while the user still sees the old revision.
      const next = sourceText.replace('R1', 'R8');
      (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
      (provider as any).externalFileChanged(uri);
      __setConfiguration({ 'kicadstudio.viewer.autoRefresh': false });
      await jest.advanceTimersByTimeAsync(1000);
      expect(panel.webview.postMessage).not.toHaveBeenCalled();
      expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
      // The setting must not prevent a deliberate read of the new revision.
      await panel.fireMessage({ type: 'requestRefresh' });
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'refresh',
          payload: expect.objectContaining({
            base64: Buffer.from(next).toString('base64')
          })
        })
      );
    } finally {
      panel.fireDispose();
      provider.dispose();
    }
  });

  it('does not deliver an in-flight automatic read after auto-refresh is disabled', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    try {
      const next = Buffer.from(sourceText.replace('R1', 'R8'));
      let finishRead: ((value: Buffer) => void) | undefined;
      (workspace.fs.readFile as jest.Mock)
        .mockResolvedValue(next)
        .mockImplementationOnce(
          () =>
            new Promise<Buffer>((resolve) => {
              finishRead = resolve;
            })
        );
      (provider as any).externalFileChanged(uri);
      await jest.advanceTimersByTimeAsync(1000);
      expect(finishRead).toBeDefined();
      __setConfiguration({ 'kicadstudio.viewer.autoRefresh': false });
      finishRead!(next);
      await jest.advanceTimersByTimeAsync(0);
      expect(panel.webview.postMessage).not.toHaveBeenCalled();
      await panel.fireMessage({ type: 'requestRefresh' });
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'refresh',
          payload: expect.objectContaining({ base64: next.toString('base64') })
        })
      );
    } finally {
      panel.fireDispose();
      provider.dispose();
    }
  });

  it('explicitly refreshes from disk even with unchanged metadata and auto-refresh disabled (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    __setConfiguration({ 'kicadstudio.viewer.autoRefresh': false });
    const next = sourceText.replace('R1', 'R8');
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(next).toString('base64')
        })
      })
    );
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(2);
    provider.dispose();
  });

  it('rejects incomplete and unsaved sources on explicit reload (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    workspace.textDocuments.push({ uri, isDirty: true });
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      type: 'refreshError'
    });
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    workspace.textDocuments.length = 0;
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(sourceText.slice(0, -1))
    );
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage.mock.calls.map((c) => c[0].type)).toEqual([
      'refreshError',
      'refreshError'
    ]);
    provider.dispose();
  });

  it('queues explicit reload arriving during an older external read (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const next = sourceText.replace('R1', 'R8');
    let completeRead: ((value: Buffer) => void) | undefined;
    (workspace.fs.readFile as jest.Mock)
      .mockImplementationOnce(
        () =>
          new Promise<Buffer>((resolve) => {
            completeRead = resolve;
          })
      )
      .mockResolvedValue(Buffer.from(next));
    (provider as any).externalFileChanged(uri);
    await jest.advanceTimersByTimeAsync(640);
    expect(completeRead).toBeDefined();
    await panel.fireMessage({ type: 'requestRefresh' });
    completeRead?.(Buffer.from(sourceText));
    await jest.advanceTimersByTimeAsync(1000);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(next).toString('base64')
        })
      })
    );
    provider.dispose();
  });

  it('accepts quoted parentheses, escaped quotes and comments while rejecting extra root expressions (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const next =
      sourceText.slice(0, -1) +
      '\n; ) ignored in comment\n(text "quoted ( ) \\" \\\\ tail"))';
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(next).toString('base64')
        })
      })
    );
    panel.webview.postMessage.mockClear();
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(sourceText + ' (extra)')
    );
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      type: 'refreshError'
    });
    provider.dispose();
  });

  it('retries a superseded manual read rather than publishing its older source (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const next = sourceText.replace('R1', 'R8');
    let completeRead: ((value: Buffer) => void) | undefined;
    (workspace.fs.readFile as jest.Mock)
      .mockImplementationOnce(
        () =>
          new Promise<Buffer>((resolve) => {
            completeRead = resolve;
          })
      )
      .mockResolvedValue(Buffer.from(next));
    const pending = panel.fireMessage({ type: 'requestRefresh' });
    await jest.advanceTimersByTimeAsync(0);
    expect(completeRead).toBeDefined();
    await panel.fireMessage({ type: 'requestRefresh' });
    completeRead?.(Buffer.from(sourceText));
    await pending;
    await jest.advanceTimersByTimeAsync(1000);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(next).toString('base64')
        })
      })
    );
    provider.dispose();
  });

  it('reports a manual read failure only to visible sibling panels (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const sibling = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      sibling as unknown as vscode.WebviewPanel
    );
    sibling.visible = false;
    (workspace.fs.readFile as jest.Mock).mockRejectedValue(
      new Error('Source read failed')
    );
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      type: 'refreshError'
    });
    expect(sibling.webview.postMessage).not.toHaveBeenCalled();
    provider.dispose();
  });

  it('retains a manual refresh across a bounded unstable external-write retry (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const next = sourceText.replace('R1', 'R8');
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    let stats = 0;
    (workspace.fs.stat as jest.Mock).mockImplementation(async () => ({
      size: Buffer.byteLength(next),
      mtime: ++stats === 1 ? 10 : 11,
      ctime: 0,
      type: 1
    }));
    (provider as any).externalFileChanged(uri);
    const pending = panel.fireMessage({ type: 'requestRefresh' });
    await jest.advanceTimersByTimeAsync(165);
    await pending;
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(next).toString('base64')
        })
      })
    );
    provider.dispose();
  });

  it('never reads the entire oversized source during a same-metadata notification (#1071)', async () => {
    __setConfiguration({
      'kicadstudio.viewer.autoRefresh': true,
      'kicadstudio.viewer.largeFileThresholdBytes': 1024 * 1024
    });
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 2 * 1024 * 1024,
      mtime: 0,
      ctime: 0,
      type: 1
    });
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    try {
      (provider as any).externalFileChanged(uri);
      const pending = (provider as any).refreshDocument(uri);
      await jest.advanceTimersByTimeAsync(165);
      await pending;
      expect(workspace.fs.readFile).not.toHaveBeenCalled();
      expect(panel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'refresh',
          payload: expect.objectContaining({
            base64: '',
            disabledReason: expect.stringContaining(
              'Interactive render is disabled'
            )
          })
        })
      );
    } finally {
      provider.dispose();
    }
  });

  it('discards a pending manual source read when its last panel closes (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    let completeRead: ((value: Buffer) => void) | undefined;
    (workspace.fs.readFile as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<Buffer>((resolve) => {
          completeRead = resolve;
        })
    );
    const pending = panel.fireMessage({ type: 'requestRefresh' });
    await jest.advanceTimersByTimeAsync(0);
    expect(completeRead).toBeDefined();
    panel.fireDispose();
    completeRead?.(Buffer.from(sourceText));
    await pending;
    await jest.advanceTimersByTimeAsync(1000);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    provider.dispose();
  });

  it('keeps the bounded inline progress read for a large but supported source (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    const large = sourceText.slice(0, -1) + ' '.repeat(1024 * 1024) + ')';
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(large),
      mtime: 0,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(large));
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    expect(window.withProgress).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('Loading') }),
      expect.any(Function)
    );
    const next = large.replace('R1', 'R8');
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(next).toString('base64')
        })
      })
    );
    provider.dispose();
  });

  it('records an internal refresh read failure without sending invalid content (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (provider as any).invalidateFileCache(uri);
    (workspace.fs.readFile as jest.Mock).mockRejectedValue(
      new Error('Source disappeared')
    );
    await expect((provider as any).refreshDocument(uri)).rejects.toThrow(
      'Source disappeared'
    );
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    provider.dispose();
  });

  it('cancels queued external refresh when its last panel closes (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (provider as any).externalFileChanged(uri);
    panel.fireDispose();
    await jest.advanceTimersByTimeAsync(1000);
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    provider.dispose();
  });

  it('does not send a late manual read error to a closed viewer (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    let failRead: ((reason: Error) => void) | undefined;
    (workspace.fs.readFile as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<Buffer>((_resolve, reject) => {
          failRead = reject;
        })
    );
    const pending = panel.fireMessage({ type: 'requestRefresh' });
    await jest.advanceTimersByTimeAsync(0);
    expect(failRead).toBeDefined();
    panel.fireDispose();
    failRead?.(new Error('Source disappeared'));
    await pending;
    await jest.advanceTimersByTimeAsync(1000);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    provider.dispose();
  });

  it('delivers the newest source after another save arrives during message delivery (#1071)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const first = sourceText.replace('R1', 'R8');
    const latest = sourceText.replace('R1', 'R9');
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(first));
    let finishDelivery: ((value: boolean) => void) | undefined;
    panel.webview.postMessage.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishDelivery = resolve;
        })
    );
    const pending = panel.fireMessage({ type: 'requestRefresh' });
    await jest.advanceTimersByTimeAsync(0);
    expect(finishDelivery).toBeDefined();
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(latest));
    (provider as any).externalFileChanged(uri);
    finishDelivery?.(true);
    await pending;
    await jest.advanceTimersByTimeAsync(1000);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(2);
    expect(panel.webview.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          base64: Buffer.from(latest).toString('base64')
        })
      })
    );
    provider.dispose();
  });

  it('coalesces a burst of external updates to one redraw and ignores unchanged events (#849)', async () => {
    let changed: ((uri: vscode.Uri) => void) | undefined;
    const watcher = {
      onDidChange: jest.fn((callback: (uri: vscode.Uri) => void) => {
        changed = callback;
        return { dispose: jest.fn() };
      }),
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    };
    (workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );

    const next = sourceText.slice(0, -1) + ' (updated))';
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(next),
      mtime: 42,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    for (let i = 0; i < 25; i++) changed?.(uri);
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(2);

    changed?.(uri);
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(3);
    provider.dispose();
  });

  it('defers hidden viewers and refreshes only when visible again (#849)', async () => {
    let changed: ((uri: vscode.Uri) => void) | undefined;
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: (callback: (uri: vscode.Uri) => void) => {
        changed = callback;
        return { dispose: jest.fn() };
      },
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    panel.visible = false;
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 1234,
      mtime: 7,
      ctime: 0,
      type: 1
    });
    changed?.(uri);
    await jest.advanceTimersByTimeAsync(600);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    panel.visible = true;
    panel.fireViewState();
    await jest.advanceTimersByTimeAsync(165);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('keeps the previous render when a text editor has unsaved content (#849)', async () => {
    let changed: ((uri: vscode.Uri) => void) | undefined;
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: (callback: (uri: vscode.Uri) => void) => {
        changed = callback;
        return { dispose: jest.fn() };
      },
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    workspace.textDocuments.push({ uri, isDirty: true });
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 1234,
      mtime: 8,
      ctime: 0,
      type: 1
    });
    changed?.(uri);
    await jest.advanceTimersByTimeAsync(600);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    workspace.textDocuments[0]!.isDirty = false;
    const onSave = (workspace.onDidSaveTextDocument as jest.Mock).mock.calls.at(
      -1
    )?.[0];
    expect(onSave).toBeDefined();
    onSave({ uri, fileName: tempFile });
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    workspace.textDocuments.length = 0;
    provider.dispose();
  });

  it('ignores saved files unrelated to an open viewer (#964)', async () => {
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const onSave = (workspace.onDidSaveTextDocument as jest.Mock).mock.calls.at(
      -1
    )?.[0];
    expect(onSave).toBeDefined();

    panel.webview.postMessage.mockClear();
    onSave({
      uri: vscode.Uri.file(tempFile + '.txt'),
      fileName: tempFile + '.txt'
    });
    await jest.advanceTimersByTimeAsync(800);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('keeps the existing viewer when saved-file auto-refresh is disabled (#964)', async () => {
    __setConfiguration({ 'kicadstudio.viewer.autoRefresh': false });
    const provider = new ContextProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const onSave = (workspace.onDidSaveTextDocument as jest.Mock).mock.calls.at(
      -1
    )?.[0];
    expect(onSave).toBeDefined();

    panel.webview.postMessage.mockClear();
    onSave({ uri, fileName: tempFile });
    await jest.advanceTimersByTimeAsync(800);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('retains the last good image during incomplete writes and recovers on atomic replacement (#849)', async () => {
    let changed: ((uri: vscode.Uri) => void) | undefined;
    let created: ((uri: vscode.Uri) => void) | undefined;
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: (callback: (uri: vscode.Uri) => void) => {
        changed = callback;
        return { dispose: jest.fn() };
      },
      onDidCreate: (callback: (uri: vscode.Uri) => void) => {
        created = callback;
        return { dispose: jest.fn() };
      },
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 15,
      mtime: 10,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(`(kicad_${_label === 'pcb' ? 'pcb' : 'sch'} (footprint`)
    );
    changed?.(uri);
    await jest.advanceTimersByTimeAsync(770);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();

    const next = sourceText.replace('R1', 'R2');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(next),
      mtime: 11,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    created?.(uri);
    await jest.advanceTimersByTimeAsync(770);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('waits for stable file metadata rather than rendering an in-progress write (#849)', async () => {
    let changed: ((uri: vscode.Uri) => void) | undefined;
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: (callback: (uri: vscode.Uri) => void) => {
        changed = callback;
        return { dispose: jest.fn() };
      },
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    let statCalls = 0;
    (workspace.fs.stat as jest.Mock).mockImplementation(async () => {
      statCalls++;
      return { size: 20, mtime: statCalls === 1 ? 10 : 11, ctime: 0, type: 1 };
    });
    changed?.(uri);
    await jest.advanceTimersByTimeAsync(590);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(statCalls).toBeGreaterThanOrEqual(4);
    provider.dispose();
  });

  it('disables external file redraw when autoRefresh is false (#849)', async () => {
    let changed: ((uri: vscode.Uri) => void) | undefined;
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: (callback: (uri: vscode.Uri) => void) => {
        changed = callback;
        return { dispose: jest.fn() };
      },
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    __setConfiguration({ 'kicadstudio.viewer.autoRefresh': false });
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 100,
      mtime: 44,
      ctime: 0,
      type: 1
    });
    changed?.(uri);
    await jest.advanceTimersByTimeAsync(40);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('does not redraw on delete and can recover when a file is recreated (#849)', async () => {
    let deleted: ((uri: vscode.Uri) => void) | undefined;
    let created: ((uri: vscode.Uri) => void) | undefined;
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
      onDidCreate: (callback: (uri: vscode.Uri) => void) => {
        created = callback;
        return { dispose: jest.fn() };
      },
      onDidDelete: (callback: (uri: vscode.Uri) => void) => {
        deleted = callback;
        return { dispose: jest.fn() };
      },
      dispose: jest.fn()
    }));
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (workspace.fs.stat as jest.Mock).mockRejectedValue(new Error('missing'));
    deleted?.(uri);
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();

    const updated = sourceText.replace('R1', 'R8');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(updated),
      mtime: 77,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(updated)
    );
    created?.(uri);
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('keeps the shared file watcher until all same-type panels close (#849)', async () => {
    const watcher = {
      onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    };
    (workspace.createFileSystemWatcher as jest.Mock).mockReturnValue(watcher);
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const first = createPanel();
    const second = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      first as unknown as vscode.WebviewPanel
    );
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      second as unknown as vscode.WebviewPanel
    );
    expect(workspace.createFileSystemWatcher).toHaveBeenCalledTimes(1);
    expect(
      (workspace.createFileSystemWatcher as jest.Mock).mock.calls[0]?.[0]
    ).toEqual(
      expect.objectContaining({
        pattern: path.basename(tempFile)
      })
    );
    first.fireDispose();
    expect(watcher.dispose).not.toHaveBeenCalled();
    second.fireDispose();
    expect(watcher.dispose).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('creates independent non-recursive watchers for distinct open source files', async () => {
    const watchers: Array<{ dispose: jest.Mock }> = [];
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => {
      const watcher = {
        onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
        onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
        onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
        dispose: jest.fn()
      };
      watchers.push(watcher);
      return watcher;
    });
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const first = createPanel();
    const second = createPanel();
    const firstUri = vscode.Uri.file(tempFile);
    // Real VS Code file URIs always expose the explicit "file" scheme.
    const secondUri = Object.assign(vscode.Uri.file(tempFile + extension), {
      scheme: 'file'
    }) as vscode.Uri;
    await provider.resolveCustomEditor(
      { uri: firstUri } as vscode.CustomDocument,
      first as unknown as vscode.WebviewPanel
    );
    await provider.resolveCustomEditor(
      { uri: secondUri } as vscode.CustomDocument,
      second as unknown as vscode.WebviewPanel
    );
    expect(
      (workspace.createFileSystemWatcher as jest.Mock).mock.calls.map(
        ([pattern]) => pattern.pattern
      )
    ).toEqual([path.basename(tempFile), path.basename(secondUri.fsPath)]);
    expect(watchers).toHaveLength(2);
    first.fireDispose();
    expect(watchers[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(watchers[1]!.dispose).not.toHaveBeenCalled();
    second.fireDispose();
    expect(watchers[1]!.dispose).toHaveBeenCalledTimes(1);
    // Releasing a watcher twice is harmless and must not dispose another file.
    (provider as any).stopWatchingViewerFile(firstUri.toString());
    expect(watchers[0]!.dispose).toHaveBeenCalledTimes(1);
    provider.dispose();
  });
  it('ignores file events unrelated to a currently opened viewer (#849)', async () => {
    let changed: ((uri: vscode.Uri) => void) | undefined;
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: (callback: (uri: vscode.Uri) => void) => {
        changed = callback;
        return { dispose: jest.fn() };
      },
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    await provider.resolveCustomEditor(
      { uri: vscode.Uri.file(tempFile) } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    changed?.(vscode.Uri.file(tempFile + '.unrelated'));
    await jest.advanceTimersByTimeAsync(35);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    const next = sourceText.replace('R1', 'R8');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(next),
      mtime: 42,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    changed?.(vscode.Uri.file(tempFile));
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('checks disk metadata on focus to recover missed remote watcher events (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    panel.visible = false;
    panel.visible = true;
    panel.fireViewState();
    await jest.advanceTimersByTimeAsync(30);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 999,
      mtime: 9,
      ctime: 0,
      type: 1
    });
    panel.fireViewState();
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('does not launch concurrent viewer redraws for the same document (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );

    const first = (provider as any).refreshDocument(uri);
    const second = (provider as any).refreshDocument(uri);
    await Promise.all([first, second]);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('does not probe files on focus while auto-refresh is disabled (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (workspace.fs.stat as jest.Mock).mockClear();
    __setConfiguration({ 'kicadstudio.viewer.autoRefresh': false });
    await (provider as any).checkForChangesOnFocus(uri);
    expect(workspace.fs.stat).not.toHaveBeenCalled();
    provider.dispose();
  });

  it('retains the last image when the source disappears during a focus check (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (workspace.fs.stat as jest.Mock).mockRejectedValueOnce(
      new Error('not found')
    );
    await (provider as any).checkForChangesOnFocus(uri);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('rechecks changed size on focus even if source mtime has not changed (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const changed = sourceText.slice(0, -1) + ' (comment "new"))';
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(changed),
      mtime: 0,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(changed)
    );
    await (provider as any).checkForChangesOnFocus(uri);
    await jest.advanceTimersByTimeAsync(760);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('retains a preview if a document becomes dirty during an external refresh (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const next = sourceText.replace('R1', 'R5');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(next),
      mtime: 15,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockImplementation(async () => {
      workspace.textDocuments.push({ uri, isDirty: true });
      return Buffer.from(next);
    });
    (provider as any).pendingExternal.add(uri.toString());
    const refresh = (provider as any).refreshDocument(uri);
    await jest.advanceTimersByTimeAsync(140);
    await refresh;
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect((provider as any).panelInfo.get(panel).pendingRefresh).toBe(true);
    workspace.textDocuments.length = 0;
    provider.dispose();
  });

  it('keeps the previous render on a failed external read and retries later (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 456,
      mtime: 55,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockRejectedValueOnce(
      new Error('write in progress')
    );
    (provider as any).pendingExternal.add(uri.toString());
    const refresh = (provider as any).refreshDocument(uri);
    await jest.advanceTimersByTimeAsync(140);
    await refresh;
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    const next = sourceText.replace('R1', 'R7');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(next),
      mtime: 56,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(next));
    const refreshAfterRecovery = (provider as any).refreshDocument(uri);
    await jest.advanceTimersByTimeAsync(140);
    await refreshAfterRecovery;
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('avoids publishing a stale image if a new write arrives during the read (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const next = sourceText.replace('R1', 'R4');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(next),
      mtime: 60,
      ctime: 0,
      type: 1
    });
    let interrupted = false;
    (workspace.fs.readFile as jest.Mock).mockImplementation(async () => {
      if (!interrupted) {
        interrupted = true;
        (provider as any).externalFileChanged(uri);
      }
      return Buffer.from(next);
    });
    (provider as any).pendingExternal.add(uri.toString());
    const refresh = (provider as any).refreshDocument(uri);
    await jest.advanceTimersByTimeAsync(140);
    await refresh;
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(770);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    provider.dispose();
  });

  it('does not mark a rejected webview refresh as rendered and recovers with a retry', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const key = uri.toString();
    const changed = sourceText.replace('R1', 'R6');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(changed),
      mtime: 123,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(changed)
    );
    panel.webview.postMessage
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    (provider as any).externalFileChanged(uri);
    await jest.advanceTimersByTimeAsync(630);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect((provider as any).lastRendered.get(key)?.mtimeMs).toBe(0);
    expect((provider as any).pendingExternal.has(key)).toBe(true);
    await jest.advanceTimersByTimeAsync(800);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(2);
    expect((provider as any).lastRendered.get(key)?.mtimeMs).toBe(123);
    expect((provider as any).pendingExternal.has(key)).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    provider.dispose();
  });

  it('caps retries for an unloaded webview without acknowledging stale content', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    const key = uri.toString();
    const changed = sourceText.replace('R1', 'R6');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(changed),
      mtime: 123,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(changed)
    );
    panel.webview.postMessage.mockResolvedValue(false);
    (provider as any).externalFileChanged(uri);
    await jest.advanceTimersByTimeAsync(4000);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(3);
    expect((provider as any).lastRendered.get(key)?.mtimeMs).toBe(0);
    expect((provider as any).pendingExternal.has(key)).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    provider.dispose();
  });
  it('keeps last rendered metadata after hidden cache eviction and avoids unchanged redraw (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    panel.visible = false;
    panel.fireViewState();
    await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
    expect((provider as any).fileCache.has(uri.toString())).toBe(false);
    expect((provider as any).lastRendered.has(uri.toString())).toBe(true);
    panel.visible = true;
    panel.fireViewState();
    await jest.advanceTimersByTimeAsync(1000);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(workspace.fs.readFile).toHaveBeenCalledTimes(1);
    panel.fireDispose();
    expect((provider as any).lastRendered.has(uri.toString())).toBe(false);
    provider.dispose();
  });

  it("does not let a newly opened sibling hide an older panel's pending change (#849)", async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const first = createPanel();
    const second = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      first as unknown as vscode.WebviewPanel
    );
    expect((provider as any).lastRendered.get(uri.toString())?.mtimeMs).toBe(0);
    first.visible = false;
    first.fireViewState();
    const changed = sourceText.replace('R1', 'R9');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(changed),
      mtime: 241,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(changed)
    );
    (provider as any).externalFileChanged(uri);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      second as unknown as vscode.WebviewPanel
    );
    // The second panel already has the new source; the first still has v1.
    expect((provider as any).lastRendered.get(uri.toString())?.mtimeMs).toBe(0);
    expect(first.webview.postMessage).not.toHaveBeenCalled();
    first.visible = true;
    first.fireViewState();
    await jest.advanceTimersByTimeAsync(160);
    expect(first.webview.postMessage).toHaveBeenCalledTimes(1);
    expect((provider as any).lastRendered.get(uri.toString())?.mtimeMs).toBe(
      241
    );
    provider.dispose();
  });

  it('refreshes a hidden sibling panel on reveal after a visible sibling updates (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const visible = createPanel();
    const hidden = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      visible as unknown as vscode.WebviewPanel
    );
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      hidden as unknown as vscode.WebviewPanel
    );
    hidden.visible = false;
    hidden.fireViewState();
    const changed = sourceText.replace('R1', 'R9');
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(changed),
      mtime: 211,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(changed)
    );
    (provider as any).externalFileChanged(uri);
    await jest.advanceTimersByTimeAsync(1000);
    expect(visible.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(hidden.webview.postMessage).not.toHaveBeenCalled();
    expect((provider as any).panelInfo.get(hidden).pendingRefresh).toBe(true);
    hidden.visible = true;
    hidden.fireViewState();
    await jest.advanceTimersByTimeAsync(200);
    expect(hidden.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(visible.webview.postMessage).toHaveBeenCalledTimes(2);
    provider.dispose();
  });

  it('bounds retry work for a writer that never stabilizes (#849)', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    let statCalls = 0;
    (workspace.fs.stat as jest.Mock).mockImplementation(async () => ({
      size: 300,
      mtime: ++statCalls,
      ctime: 0,
      type: 1
    }));
    (provider as any).externalFileChanged(uri);
    await jest.advanceTimersByTimeAsync(5000);
    expect(statCalls).toBe(8);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
    provider.dispose();
  });

  it('does not mark a failed explicit refresh as displayed', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 300,
      mtime: 62,
      ctime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockRejectedValueOnce(
      new Error('Source read failed')
    );
    await panel.fireMessage({ type: 'requestRefresh' });
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      type: 'refreshError'
    });
    provider.dispose();
  });
  it('refreshes via postMessage without replacing HTML', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    const initialHtml = panel.webview.html;

    await (provider as any).refreshDocument(document.uri);

    expect(panel.webview.html).toBe(initialHtml);
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'refresh',
        payload: expect.objectContaining({
          fileName: path.basename(tempFile)
        })
      })
    );
  });

  it('notifies diagnostics when a visible viewer reloads', async () => {
    const onViewerReload = jest.fn();
    const provider = new (
      ContextProvider as never as {
        new (
          context: vscode.ExtensionContext,
          svgFallbackProvider: undefined,
          viewerState: ViewerStateStore,
          resolveProject: undefined,
          onViewerReload: (uri: vscode.Uri) => void
        ): InstanceType<typeof ContextProvider>;
      }
    )(
      {
        extensionUri: vscode.Uri.file('/extension')
      } as vscode.ExtensionContext,
      undefined,
      new ViewerStateStore(),
      undefined,
      onViewerReload
    );
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );

    await (provider as any).refreshDocument(document.uri);

    expect(onViewerReload).toHaveBeenCalledWith(document.uri, undefined);
  });

  it('keeps hidden viewers out of loading state until refresh becomes visible', async () => {
    const viewerState = new ViewerStateStore();
    const provider = new (
      ContextProvider as never as {
        new (
          context: vscode.ExtensionContext,
          svgFallbackProvider: undefined,
          viewerState: ViewerStateStore
        ): InstanceType<typeof ContextProvider>;
      }
    )(
      {
        extensionUri: vscode.Uri.file('/extension')
      } as vscode.ExtensionContext,
      undefined,
      viewerState
    );
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    panel.visible = false;

    await (provider as any).refreshDocument(document.uri);

    expect(viewerState.getSnapshot()).toEqual({ viewers: [] });
  });

  it('uses file metadata before full reads for oversized KiCad files', async () => {
    __setConfiguration({
      'kicadstudio.viewer.autoRefresh': true,
      'kicadstudio.viewer.largeFileThresholdBytes': 1024 * 1024
    });
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 2 * 1024 * 1024,
      ctime: 0,
      mtime: 0,
      type: 1
    });
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );

    expect(workspace.fs.readFile).not.toHaveBeenCalled();
    expect(panel.webview.html).toContain('Interactive render is disabled');
  });

  it('skips oversized non-file URI metadata instead of doing a full read', async () => {
    __setConfiguration({
      'kicadstudio.viewer.autoRefresh': true,
      'kicadstudio.viewer.largeFileThresholdBytes': 1024 * 1024
    });
    const remoteUri = Object.assign(vscode.Uri.parse('vscode-remote://board'), {
      scheme: 'vscode-remote',
      fsPath: '/remote/board.kicad_pcb',
      path: '/remote/board.kicad_pcb',
      toString: () => 'vscode-remote://board'
    }) as vscode.Uri;
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: 2 * 1024 * 1024,
      ctime: 0,
      mtime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(sourceText, 'utf8')
    );
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const document = {
      uri: remoteUri
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );

    expect(workspace.fs.readFile).not.toHaveBeenCalled();
    expect(panel.webview.html).toContain('Interactive render is disabled');
  });

  it('uses VS Code workspace reads for bounded non-file URI metadata', async () => {
    __setConfiguration({
      'kicadstudio.viewer.autoRefresh': true,
      'kicadstudio.viewer.largeFileThresholdBytes':
        Buffer.byteLength(sourceText) + 1
    });
    const remoteUri = Object.assign(vscode.Uri.parse('vscode-remote://board'), {
      scheme: 'vscode-remote',
      fsPath: '/remote/board.kicad_pcb',
      path: '/remote/board.kicad_pcb',
      toString: () => 'vscode-remote://board'
    }) as vscode.Uri;
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(sourceText),
      ctime: 0,
      mtime: 0,
      type: 1
    });
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(sourceText, 'utf8')
    );
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const document = {
      uri: remoteUri
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );

    expect(workspace.fs.readFile).toHaveBeenCalledWith(remoteUri);
    expect(panel.webview.html).toContain('data-engine-kind="kicanvas"');
  });

  it('rejects invalid PNG export payloads from the webview bridge', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;
    (window.showSaveDialog as jest.Mock).mockResolvedValue(
      vscode.Uri.file(path.join(os.tmpdir(), 'invalid-snapshot.png'))
    );

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    await panel.fireMessage({
      type: 'exportPng',
      payload: {
        dataUrl: 'data:text/plain;base64,ZmFrZQ=='
      }
    });

    expect(workspace.fs.writeFile).not.toHaveBeenCalled();
    expect(window.showErrorMessage).toHaveBeenCalledWith(
      'Only PNG data URLs can be saved from the viewer.'
    );
  });

  it('serves SVG fallback requests through the provider bridge', async () => {
    const provider = new ContextProvider(
      {
        extensionUri: vscode.Uri.file('/extension')
      } as vscode.ExtensionContext,
      async () => '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
    );
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    await panel.fireMessage({
      type: 'requestSvgFallback',
      payload: {
        requestId: 'req-1'
      }
    });

    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      type: 'svgFallback',
      payload: {
        requestId: 'req-1',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
      }
    });
  });

  it('persists viewer engine diagnostics from viewer state messages', async () => {
    const viewerState = new ViewerStateStore();
    const provider = new (
      ContextProvider as never as {
        new (
          context: vscode.ExtensionContext,
          svgFallbackProvider: undefined,
          viewerState: ViewerStateStore
        ): InstanceType<typeof ContextProvider>;
      }
    )(
      {
        extensionUri: vscode.Uri.file('/extension')
      } as vscode.ExtensionContext,
      undefined,
      viewerState
    );
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    await panel.fireMessage({
      type: 'viewerState',
      payload: {
        zoom: 1,
        grid: false,
        theme: 'kicad',
        engine: {
          kind: 'cli-svg-fallback',
          label: 'CLI SVG fallback',
          reason: 'KiCanvas created a blank render surface for this file.',
          capabilities: {
            interactive: false,
            fit: true,
            zoom: true,
            exportPng: true,
            exportSvg: true,
            selection: false,
            layers: false
          }
        }
      }
    });

    expect(viewerState.getState(document.uri)).toEqual(
      expect.objectContaining({
        engine: expect.objectContaining({
          kind: 'cli-svg-fallback',
          label: 'CLI SVG fallback',
          reason: expect.stringContaining('blank render surface'),
          capabilities: expect.objectContaining({
            fit: true,
            zoom: true,
            exportPng: true,
            layers: false
          })
        })
      })
    );
  });

  it.each(['normal', 'dim', 'solo'] as const)(
    'persists focused layers in %s mode while rejecting invalid mode state',
    async (layerMode) => {
      const viewerState = new ViewerStateStore();
      const provider = new (
        ContextProvider as never as {
          new (
            context: vscode.ExtensionContext,
            svgFallbackProvider: undefined,
            viewerState: ViewerStateStore
          ): InstanceType<typeof ContextProvider>;
        }
      )(
        {
          extensionUri: vscode.Uri.file('/extension')
        } as vscode.ExtensionContext,
        undefined,
        viewerState
      );
      const panel = createPanel();
      const document = {
        uri: vscode.Uri.file(tempFile)
      } as vscode.CustomDocument;
      await provider.resolveCustomEditor(
        document,
        panel as unknown as vscode.WebviewPanel
      );

      await panel.fireMessage({
        type: 'viewerState',
        payload: {
          zoom: 1,
          grid: true,
          theme: 'dark',
          activeLayers: ['F.Cu', 'In1.Cu'],
          focusedLayer: 'In1.Cu',
          layerMode,
          zoneFillsVisible: layerMode === 'solo'
        }
      });
      expect(viewerState.getState(document.uri)).toEqual(
        expect.objectContaining({
          activeLayers: ['F.Cu', 'In1.Cu'],
          focusedLayer: 'In1.Cu',
          layerMode,
          zoneFillsVisible: layerMode === 'solo'
        })
      );

      // Malformed state must not inject invalid focus, mode, or zone visibility.
      await panel.fireMessage({
        type: 'viewerState',
        payload: {
          zoom: 1,
          grid: true,
          theme: 'dark',
          focusedLayer: '',
          layerMode: 'x-ray',
          zoneFillsVisible: 'invalid'
        }
      });
      expect(viewerState.getState(document.uri)).toEqual({
        zoom: 1,
        grid: true,
        theme: 'dark'
      });
      provider.dispose();
    }
  );

  it('untracks panels when the webview is disposed', async () => {
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext);
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );

    const panels = (provider as any).panels.get(document.uri.toString());
    expect(panels.size).toBe(1);

    panel.fireDispose();

    expect((provider as any).panels.has(document.uri.toString())).toBe(false);
  });

  it('extracts PCB metadata for layers and tuning profiles', () => {
    if (extension !== '.kicad_pcb') {
      return;
    }

    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext) as unknown as PcbEditorProvider;
    const metadata = (provider as any).buildViewerMetadata(
      vscode.Uri.file(tempFile),
      `(kicad_pcb
        (layers
          (0 "F.Cu" signal)
          (31 "B.Cu" signal)
        )
        (tuning_profile
          (name "DDR4")
          (layer "F.Cu")
          (impedance "50")
          (propagation_speed "150")
        )
      )`
    ) as {
      layers?: Array<{ name: string }>;
      tuningProfiles?: Array<{ name: string; layer?: string }>;
    };

    expect(metadata.layers?.map((layer) => layer.name)).toEqual([
      'F.Cu',
      'B.Cu'
    ]);
    expect(metadata.tuningProfiles?.[0]).toEqual(
      expect.objectContaining({ name: 'DDR4', layer: 'F.Cu' })
    );
  });

  it('exposes compact PCB layer metadata through the actual provider (#1085)', () => {
    if (extension !== '.kicad_pcb') return;
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext) as unknown as PcbEditorProvider;
    const metadata = (provider as any).buildViewerMetadata(
      vscode.Uri.file(tempFile),
      '(kicad_pcb (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user)))'
    );
    expect(metadata.layers).toEqual([
      { name: 'F.Cu', kind: 'signal', visible: true },
      { name: 'B.Cu', kind: 'signal', visible: true },
      { name: 'Edge.Cuts', kind: 'user', visible: true }
    ]);
    provider.dispose();
  });

  it('indexes only placed schematic references, excluding library definitions', () => {
    if (extension !== '.kicad_sch') return;
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext) as unknown as SchematicEditorProvider;
    const metadata = (provider as any).buildViewerMetadata(
      vscode.Uri.file(tempFile),
      `(kicad_sch
  (lib_symbols
    (symbol "Device:TEST"
      (property "Reference" "LIBRARY_ONLY")
    )
  )
  (symbol
    (lib_id "Device:TEST")
    (property "Reference" "R7" (at 10 12 0))
    (property "Value" "1k" (at 10 14 0))
    (uuid "12345678-1234-1234-1234-123456789abc")
  )
  (symbol
    (lib_id "Device:TEST")
    (property "Reference" "H2" (at 20 20 0))
  )
)`
    ) as { references?: string[] };
    expect(metadata.references).toEqual(['R7', 'H2']);
    expect(metadata.references).not.toContain('LIBRARY_ONLY');
  });

  it('distinguishes an empty schematic from unavailable reference metadata', () => {
    if (extension !== '.kicad_sch') return;
    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext) as unknown as SchematicEditorProvider;
    const metadata = (provider as any).buildViewerMetadata(
      vscode.Uri.file(tempFile),
      '(kicad_sch (version 20261108))'
    ) as { references?: string[] };
    expect(metadata.references).toEqual([]);
  });

  it('adds schematic hop-over metadata notes for KiCad 10 fixtures', () => {
    if (extension !== '.kicad_sch') {
      return;
    }

    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext) as unknown as SchematicEditorProvider;
    // KiCad 10 hop-overs are top-level (arc ...) elements, NOT (junction ...).
    // The arc line must be indented with exactly 2 spaces to match the regex.
    const metadata = (provider as any).buildViewerMetadata(
      vscode.Uri.file(tempFile),
      '(kicad_sch\n  (version 20260301)\n  (arc (start 45 50) (mid 50 55) (end 55 50))\n)'
    ) as { hopOvers?: Array<{ x: number; y: number }>; notes?: string[] };

    expect(metadata.hopOvers).toEqual([{ x: 45, y: 50 }]);
    expect(metadata.notes).toEqual([
      '1 KiCad 10 hop-over arc detected. Overlay hint shown until KiCanvas renders them natively.'
    ]);
  });

  it('extracts hierarchical schematic sheets into viewer metadata', () => {
    if (extension !== '.kicad_sch') {
      return;
    }

    const provider = new ContextProvider({
      extensionUri: vscode.Uri.file('/extension')
    } as vscode.ExtensionContext) as unknown as SchematicEditorProvider;
    const metadata = (provider as any).buildViewerMetadata(
      vscode.Uri.file(tempFile),
      `(kicad_sch
        (version 20250316)
        (sheet
          (at 40.64 50.8)
          (size 20.32 15.24)
          (uuid "60000000-0000-0000-0000-000000000002")
          (property "Sheetname" "Power" (at 40.64 48.26 0))
          (property "Sheetfile" "power.kicad_sch" (at 40.64 66.04 0))
        )
      )`
    ) as {
      sheets?: Array<{ id: string; name: string; file?: string | undefined }>;
    };

    expect(metadata.sheets).toEqual([
      {
        id: 'power.kicad_sch',
        name: 'Power',
        file: 'power.kicad_sch'
      }
    ]);
  });

  it('passes the active KiCad board background color into the fallback payload', async () => {
    if (extension !== '.kicad_pcb') {
      return;
    }

    const originalAppData = process.env['APPDATA'];
    const originalHome = process.env['HOME'];
    const originalXdgConfigHome = process.env['XDG_CONFIG_HOME'];
    const fakeAppData = fs.mkdtempSync(
      path.join(os.tmpdir(), 'kicadstudio-appdata-')
    );
    let kicadConfigDir: string;

    if (process.platform === 'win32') {
      process.env['APPDATA'] = fakeAppData;
      kicadConfigDir = path.join(fakeAppData, 'kicad', '10.0');
    } else if (process.platform === 'darwin') {
      process.env['HOME'] = fakeAppData;
      kicadConfigDir = path.join(
        fakeAppData,
        'Library',
        'Preferences',
        'kicad',
        '10.0'
      );
    } else {
      process.env['XDG_CONFIG_HOME'] = fakeAppData;
      kicadConfigDir = path.join(fakeAppData, 'kicad', '10.0');
    }

    fs.mkdirSync(path.join(kicadConfigDir, 'colors'), { recursive: true });
    fs.writeFileSync(
      path.join(kicadConfigDir, 'pcbnew.json'),
      JSON.stringify({
        appearance: {
          color_theme: 'user'
        }
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(kicadConfigDir, 'colors', 'user.json'),
      JSON.stringify({
        board: {
          background: 'rgb(1, 2, 3)'
        }
      }),
      'utf8'
    );

    try {
      const provider = new ContextProvider({
        extensionUri: vscode.Uri.file('/extension')
      } as vscode.ExtensionContext);
      const panel = createPanel();
      const document = {
        uri: vscode.Uri.file(tempFile)
      } as vscode.CustomDocument;

      await provider.resolveCustomEditor(
        document,
        panel as unknown as vscode.WebviewPanel
      );

      expect(panel.webview.html).toContain('rgb(1, 2, 3)');
    } finally {
      process.env['APPDATA'] = originalAppData;
      process.env['HOME'] = originalHome;
      process.env['XDG_CONFIG_HOME'] = originalXdgConfigHome;
      fs.rmSync(fakeAppData, { recursive: true, force: true });
    }
  });

  it('persists the OASLANA-18 tools panel collapsed state in workspace state', async () => {
    const context = createExtensionContextMock();
    const viewerState = new ViewerStateStore();
    const provider = new (
      ContextProvider as never as {
        new (
          context: vscode.ExtensionContext,
          svgFallbackProvider: undefined,
          viewerState: ViewerStateStore
        ): InstanceType<typeof ContextProvider>;
      }
    )(context as unknown as vscode.ExtensionContext, undefined, viewerState);
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    await panel.fireMessage({
      type: 'viewerState',
      payload: {
        zoom: 1.25,
        grid: true,
        theme: 'light',
        toolsPanelCollapsed: false
      }
    });

    expect(context.workspaceState.update).toHaveBeenCalledWith(
      'kicadstudio.viewer.toolsPanelCollapsed',
      false
    );
    expect(viewerState.getState(document.uri)).toEqual(
      expect.objectContaining({
        toolsPanelCollapsed: false
      })
    );
  });

  it('skips redundant OASLANA-18 workspace preference writes when collapsed state is unchanged', async () => {
    const context = createExtensionContextMock();
    await context.workspaceState.update(
      'kicadstudio.viewer.toolsPanelCollapsed',
      false
    );
    (context.workspaceState.update as jest.Mock).mockClear();
    const viewerState = new ViewerStateStore();
    const provider = new (
      ContextProvider as never as {
        new (
          context: vscode.ExtensionContext,
          svgFallbackProvider: undefined,
          viewerState: ViewerStateStore
        ): InstanceType<typeof ContextProvider>;
      }
    )(context as unknown as vscode.ExtensionContext, undefined, viewerState);
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );
    await panel.fireMessage({
      type: 'viewerState',
      payload: {
        zoom: 1.25,
        grid: true,
        theme: 'light',
        toolsPanelCollapsed: false
      }
    });

    expect(context.workspaceState.update).not.toHaveBeenCalled();
    expect(viewerState.getState(document.uri)).toEqual(
      expect.objectContaining({
        toolsPanelCollapsed: false
      })
    );
  });

  it('restores the OASLANA-18 workspace tools panel preference into new viewer payloads', async () => {
    const context = createExtensionContextMock();
    await context.workspaceState.update(
      'kicadstudio.viewer.toolsPanelCollapsed',
      false
    );
    const provider = new ContextProvider(
      context as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    const document = {
      uri: vscode.Uri.file(tempFile)
    } as vscode.CustomDocument;

    await provider.resolveCustomEditor(
      document,
      panel as unknown as vscode.WebviewPanel
    );

    expect(panel.webview.html).toContain('"toolsPanelCollapsed":false');
  });
});

describe('PcbEditorProvider padstack guard (#1093)', () => {
  let tempFile: string;
  const originalTrusted = workspace.isTrusted;

  beforeEach(() => {
    tempFile = path.join(
      os.tmpdir(),
      `kicadstudio-padstack-${Date.now()}.kicad_pcb`
    );
    (workspace.fs.writeFile as jest.Mock).mockReset();
    (workspace.createFileSystemWatcher as jest.Mock).mockReset();
    (workspace.createFileSystemWatcher as jest.Mock).mockImplementation(() => ({
      onDidChange: jest.fn(() => ({ dispose: jest.fn() })),
      onDidCreate: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDelete: jest.fn(() => ({ dispose: jest.fn() })),
      dispose: jest.fn()
    }));
    workspace.isTrusted = true;
  });

  afterEach(() => {
    workspace.isTrusted = originalTrusted;
    fs.rmSync(tempFile, { force: true });
  });

  it('keeps ordinary PCBs interactive with empty disabledReason', async () => {
    const pcb = `(kicad_pcb (version 20250114)
      (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
      (footprint "R1" (pad "1" thru_hole circle (at 0 0) (size 1 1) (drill 0.5) (layers "*.Cu"))))`;
    fs.writeFileSync(tempFile, pcb, 'utf8');
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(pcb, 'utf8')
    );
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(pcb),
      ctime: 0,
      mtime: 0,
      type: 1
    });

    const provider = new PcbEditorProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext
    );
    const panel = createPanel();
    await provider.resolveCustomEditor(
      { uri: vscode.Uri.file(tempFile) } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );

    const payloadMatch = panel.webview.html.match(
      /<script id="viewer-payload" nonce="[^"]+" type="application\/json">([\s\S]*?)<\/script>/
    );
    expect(payloadMatch).not.toBeNull();
    const payload = JSON.parse(payloadMatch![1]!);
    expect(payload.disabledReason).toBe('');
    expect(payload.base64).toBe(Buffer.from(pcb, 'utf8').toString('base64'));
    expect(payload.metadata?.padstackLimitation).toBeUndefined();
    provider.dispose();
  });

  it('fails closed for custom padstack PCBs while preserving layers and native inspection', async () => {
    const pcb = `(kicad_pcb (version 20260201)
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
    fs.writeFileSync(tempFile, pcb, 'utf8');
    const beforeBytes = fs.readFileSync(tempFile);
    (workspace.fs.readFile as jest.Mock).mockResolvedValue(
      Buffer.from(pcb, 'utf8')
    );
    (workspace.fs.stat as jest.Mock).mockResolvedValue({
      size: Buffer.byteLength(pcb),
      ctime: 0,
      mtime: 0,
      type: 1
    });

    const svgFallbackProvider = jest
      .fn()
      .mockResolvedValue(
        '<svg viewBox="0 0 100 100"><desc>Image generated by PCBNEW</desc></svg>'
      );
    const provider = new PcbEditorProvider(
      createExtensionContextMock() as unknown as vscode.ExtensionContext,
      svgFallbackProvider
    );
    const panel = createPanel();
    const uri = vscode.Uri.file(tempFile);
    await provider.resolveCustomEditor(
      { uri } as vscode.CustomDocument,
      panel as unknown as vscode.WebviewPanel
    );

    const payloadMatch = panel.webview.html.match(
      /<script id="viewer-payload" nonce="[^"]+" type="application\/json">([\s\S]*?)<\/script>/
    );
    expect(payloadMatch).not.toBeNull();
    const payload = JSON.parse(payloadMatch![1]!);
    expect(payload.base64).toBe('');
    expect(payload.disabledReason).toContain('padstack');
    expect(payload.disabledReason).not.toContain(
      'Interactive render is disabled'
    );
    expect(
      payload.metadata?.layers?.map((layer: { name: string }) => layer.name)
    ).toEqual(['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu']);
    expect(payload.metadata?.padstackLimitation?.padCount).toBe(1);
    expect(payload.metadata?.notes).toEqual([payload.disabledReason]);

    // Trusted workspace can inspect In1.Cu via native KiCad CLI fallback.
    await panel.fireMessage({
      type: 'requestNativeInnerLayer',
      payload: { requestId: 'padstack-in1', layer: 'In1.Cu' }
    });
    expect(svgFallbackProvider).toHaveBeenCalledWith(
      uri,
      'In1.Cu',
      undefined,
      false
    );
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'nativeInnerLayerSvg',
        payload: expect.objectContaining({ requestId: 'padstack-in1' })
      })
    );

    // Untrusted workspace rejects native CLI inspection.
    workspace.isTrusted = false;
    svgFallbackProvider.mockClear();
    panel.webview.postMessage.mockClear();
    await panel.fireMessage({
      type: 'requestNativeInnerLayer',
      payload: { requestId: 'padstack-untrusted', layer: 'In2.Cu' }
    });
    expect(svgFallbackProvider).not.toHaveBeenCalled();
    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      type: 'nativeInnerLayerUnavailable',
      payload: { requestId: 'padstack-untrusted' }
    });

    // Source file bytes remain untouched on disk.
    expect(fs.readFileSync(tempFile).equals(beforeBytes)).toBe(true);
    expect(workspace.fs.writeFile).not.toHaveBeenCalled();
    provider.dispose();
  });
});
