import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  COMMANDS,
  SCHEMATIC_EDITOR_VIEW_TYPE,
  SETTINGS,
  VIEWER_DEFAULT_LARGE_FILE_THRESHOLD_BYTES,
  VIEWER_HIDDEN_CACHE_RELEASE_MS,
  WEBVIEW_MESSAGE_DEBOUNCE_MS
} from '../constants';
import type { ProjectContext, ViewerMetadata, ViewerState } from '../types';
import { ViewerStateStore } from '../state/stateStores';
import {
  rebuildAccumulatedPcbPreview,
  selectBoundedPcbPreview,
  type BoundedPcbPreview,
  type PcbPreviewBounds
} from './viewer/densePcbPreview';
import { bufferToBase64 } from '../utils/fileUtils';
import {
  asNumber,
  asRecord,
  asString,
  hasType,
  isRecord
} from '../utils/webviewMessages';
import {
  createKiCanvasViewerHtml,
  createViewerErrorHtml,
  kicanvasUri,
  viewerCssUri
} from './viewerHtml';
import {
  createViewerEngineState,
  isViewerEngineKind
} from './viewer/viewerEngine';

const PROGRESS_INLINE_WARNING_BYTES = 1 * 1024 * 1024;
const LARGE_FILE_METADATA_BYTES = 512 * 1024;
const MAX_PNG_EXPORT_BYTES = 20 * 1024 * 1024;
// Opt-in preview can read a large source only within a finite memory budget.
const MAX_PARTIAL_SOURCE_BYTES = 80 * 1024 * 1024;
const PNG_SIGNATURE = '89504e470d0a1a0a';
const VIEWER_TOOLS_PANEL_COLLAPSED_KEY =
  'kicadstudio.viewer.toolsPanelCollapsed';

// Change notifications are event-driven; no periodic filesystem polling.
const EXTERNAL_FILE_SETTLE_MS = 120;
// Never spin indefinitely on an external writer that never stabilizes.
const EXTERNAL_SETTLE_RETRY_LIMIT = 2;
// When a visible webview is temporarily unloaded, bounded message retries.
const WEBVIEW_DELIVERY_RETRY_LIMIT = 2;

interface ViewerPayload {
  fileName: string;
  base64: string;
  disabledReason: string;
  theme: string;
  fallbackBackground: string;
  metadata?: ViewerMetadata | undefined;
  restoreState?: ViewerState;
}

interface CachedFilePayload {
  base64: string;
  disabledReason: string;
  mtimeMs: number;
  size: number;
  contentDigest: string | undefined;
  metadata?: ViewerMetadata | undefined;
}

interface SvgFallbackRequest {
  requestId: string;
  renderRevision: number;
  changeRevision: number;
}

interface PanelInfo {
  uri: vscode.Uri;
  pendingRefresh: boolean;
  state?: ViewerState | undefined;
  releaseTimer?: NodeJS.Timeout | undefined;
  partialPage?: BoundedPcbPreview | undefined;
  partialBusy?: boolean;
  /** Host-owned revision of the source actually scheduled for this panel. */
  renderRevision: number;
  /** One active native composite export and at most one queued latest request. */
  svgFallback?: { next: SvgFallbackRequest | undefined } | undefined;
}

type ViewerSvgFallbackProvider = (
  uri: vscode.Uri,
  nativeLayer?: string,
  boundedSource?: string,
  sourcePageCoordinates?: boolean
) => Promise<string | undefined>;
type ViewerProjectResolver = (uri: vscode.Uri) => ProjectContext | undefined;
type ViewerReloadObserver = (
  uri: vscode.Uri,
  project: ProjectContext | undefined
) => void;

/**
 * Shared custom editor provider for KiCanvas-backed viewers.
 */
export abstract class BaseKiCanvasEditorProvider
  implements vscode.CustomReadonlyEditorProvider, vscode.Disposable
{
  protected abstract readonly fileExtension: string;
  protected abstract readonly fileType: 'schematic' | 'board';
  protected abstract readonly viewerTitle: string;

  private readonly panels = new Map<string, Set<vscode.WebviewPanel>>();
  private readonly readyPanels = new WeakSet<vscode.WebviewPanel>();
  private readonly pendingReferenceFocus = new Map<string, string>();
  private readonly pendingNativeLayer = new Set<vscode.WebviewPanel>();
  private readonly panelInfo = new Map<vscode.WebviewPanel, PanelInfo>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly refreshDebounce = new Map<string, NodeJS.Timeout>();
  private readonly fileCache = new Map<string, CachedFilePayload>();
  // Last source delivered to visible panels, not a render-completion
  // acknowledgement. Its digest survives hidden-viewer payload eviction.
  private readonly lastRendered = new Map<
    string,
    Pick<CachedFilePayload, 'mtimeMs' | 'size' | 'contentDigest'>
  >();
  // Exact non-recursive watchers live only while a matching editor is open.
  private readonly fileWatchers = new Map<
    string,
    { watcher: vscode.FileSystemWatcher; listeners: vscode.Disposable[] }
  >();
  private readonly pendingExternal = new Set<string>();
  private readonly pendingManual = new Set<string>();
  private readonly settleRetries = new Map<string, number>();
  private readonly deliveryRetries = new Map<string, number>();
  private readonly changeRevision = new Map<string, number>();
  private readonly refreshing = new Set<string>();
  private theme = vscode.workspace
    .getConfiguration()
    .get<string>(SETTINGS.viewerTheme, 'kicad');

  /** Fires whenever a viewer panel for this file type becomes the active editor. */
  private readonly _onDidActivate = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidActivate: vscode.Event<vscode.Uri> = this._onDidActivate.event;

  constructor(
    protected readonly context: vscode.ExtensionContext,
    private readonly svgFallbackProvider?: ViewerSvgFallbackProvider,
    private readonly viewerState = new ViewerStateStore(),
    private readonly resolveProject?: ViewerProjectResolver,
    private readonly onViewerReload?: ViewerReloadObserver
  ) {
    this.disposables.push(
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (!document.fileName.endsWith(this.fileExtension)) {
          return;
        }
        this.invalidateFileCache(document.uri);
        if (
          !vscode.workspace
            .getConfiguration()
            .get<boolean>(SETTINGS.viewerAutoRefresh, true)
        ) {
          return;
        }
        this.scheduleRefresh(document.uri);
      })
    );
  }

  dispose(): void {
    this.stopWatchingViewerFiles();
    for (const timeout of this.refreshDebounce.values()) {
      clearTimeout(timeout);
    }
    for (const info of this.panelInfo.values()) {
      if (info.releaseTimer) {
        clearTimeout(info.releaseTimer);
      }
    }
    this.disposables.forEach((item) => item.dispose());
    this._onDidActivate.dispose();
  }

  setTheme(theme: string): void {
    this.theme = theme;
    for (const [panel, info] of this.panelInfo) {
      void panel.webview.postMessage({
        type: 'setTheme',
        payload: {
          theme,
          fallbackBackground: resolveViewerFallbackBackground(
            this.fileType,
            theme
          ),
          restoreState: this.withWorkspaceViewerPreferences(
            info.uri,
            info.state ?? this.viewerState.getState(info.uri)
          )
        }
      });
    }
  }

  getViewerState(uri: vscode.Uri): ViewerState | undefined {
    return this.viewerState.getState(uri);
  }

  async focusReference(uri: vscode.Uri, reference: string): Promise<boolean> {
    if (
      this.fileType !== 'schematic' ||
      !reference.trim() ||
      reference.length > 128
    ) {
      return false;
    }
    const key = uri.toString();
    const panels = this.panels.get(key);
    if (!panels?.size) {
      return false;
    }
    const panel = [...panels].find((entry) => entry.visible) ?? [...panels][0]!;
    panel.reveal(vscode.ViewColumn.Active);
    if (!this.readyPanels.has(panel)) {
      this.pendingReferenceFocus.set(key, reference.trim());
      return true;
    }
    return panel.webview.postMessage({
      type: 'focusReference',
      payload: { reference: reference.trim() }
    });
  }

  protected buildViewerMetadata(
    _uri: vscode.Uri,
    _text: string
  ): ViewerMetadata | undefined {
    return undefined;
  }

  protected getInteractiveRenderLimitation(
    _uri: vscode.Uri,
    _text: string
  ): string | undefined {
    return undefined;
  }

  async openCustomDocument(uri: vscode.Uri): Promise<vscode.CustomDocument> {
    return {
      uri,
      dispose() {}
    };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    try {
      webviewPanel.webview.options = {
        enableScripts: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.context.extensionUri, 'media')
        ]
      };
      this.trackPanel(document.uri, webviewPanel);
      // Notify listeners (e.g. BomViewProvider) that this viewer has opened.
      this._onDidActivate.fire(document.uri);
      // Use a per-panel disposable store so listeners are released when the panel closes,
      // rather than accumulating in the instance-level array for the provider's lifetime.
      const panelDisposables: vscode.Disposable[] = [];
      panelDisposables.push(
        webviewPanel.onDidDispose(() => {
          this.untrackPanel(document.uri, webviewPanel);
          panelDisposables.forEach((d) => d.dispose());
        }),
        webviewPanel.onDidChangeViewState((event) => {
          const info = this.panelInfo.get(event.webviewPanel);
          if (!info) {
            return;
          }
          if (event.webviewPanel.visible) {
            // Notify listeners that this panel has become the active viewer.
            this._onDidActivate.fire(info.uri);
            if (info.releaseTimer) {
              clearTimeout(info.releaseTimer);
              info.releaseTimer = undefined;
            }
            if (info.pendingRefresh) {
              info.pendingRefresh = false;
              void this.refreshDocument(info.uri);
            } else {
              // Covers missed watcher events on remote/network filesystems.
              void this.checkForChangesOnFocus(info.uri);
            }
          } else {
            info.releaseTimer = setTimeout(() => {
              this.invalidateFileCache(info.uri);
            }, VIEWER_HIDDEN_CACHE_RELEASE_MS);
          }
        }),
        webviewPanel.webview.onDidReceiveMessage(async (message: unknown) => {
          if (!hasType(message, VIEWER_OUTBOUND_MESSAGE_TYPES)) {
            return;
          }
          if (message.type === 'ready') {
            this.readyPanels.add(webviewPanel);
            const reference = this.pendingReferenceFocus.get(
              document.uri.toString()
            );
            if (reference) {
              this.pendingReferenceFocus.delete(document.uri.toString());
              await webviewPanel.webview.postMessage({
                type: 'focusReference',
                payload: { reference }
              });
            }
          }
          if (message.type === 'openInKiCad') {
            await vscode.commands.executeCommand(
              COMMANDS.openInKiCad,
              document.uri
            );
          }
          if (message.type === 'openSchematicSheet') {
            const request = asRecord(message.payload);
            const id = asString(request?.['id']);
            const respond = async (ok: boolean, message: string) => {
              await webviewPanel.webview.postMessage({
                type: 'sheetOpenResult',
                payload: { ok, message }
              });
            };
            if (this.fileType !== 'schematic' || !id || id.length > 256) {
              await respond(false, 'Invalid schematic sheet selection.');
              return;
            }
            try {
              // Resolve against freshly parsed source; a webview-provided
              // path is never accepted as an authority or opened directly.
              const stat = await fs.promises.stat(document.uri.fsPath);
              if (!stat.isFile() || stat.size > 8 * 1024 * 1024) {
                throw new Error(
                  'Schematic source is too large for sheet lookup.'
                );
              }
              const sourceText = await fs.promises.readFile(
                document.uri.fsPath,
                'utf8'
              );
              const sheet = this.buildViewerMetadata(
                document.uri,
                sourceText
              )?.sheets?.find((entry) => entry.id === id);
              if (
                !sheet?.file ||
                path.extname(sheet.file).toLowerCase() !== '.kicad_sch'
              ) {
                throw new Error(
                  'The selected sheet has no valid schematic file.'
                );
              }
              const basePath =
                vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ??
                path.dirname(document.uri.fsPath);
              const root = await fs.promises.realpath(basePath);
              const destination = await fs.promises.realpath(
                path.resolve(path.dirname(document.uri.fsPath), sheet.file)
              );
              const relative = path.relative(root, destination);
              if (
                !relative ||
                relative === '..' ||
                relative.startsWith('..' + path.sep) ||
                path.isAbsolute(relative)
              ) {
                throw new Error(
                  'The selected sheet is outside the current project.'
                );
              }
              if (!(await fs.promises.stat(destination)).isFile()) {
                throw new Error('The selected sheet is not a schematic file.');
              }
              await vscode.commands.executeCommand(
                'vscode.openWith',
                vscode.Uri.file(destination),
                SCHEMATIC_EDITOR_VIEW_TYPE
              );
              await respond(true, 'Opened the selected schematic sheet.');
            } catch {
              await respond(
                false,
                'Unable to open the selected child schematic. Check its file in KiCad.'
              );
            }
            return;
          }
          if (message.type === 'requestPartialPreview') {
            await this.requestPartialPreview(
              webviewPanel,
              document.uri,
              message.payload
            );
          }
          if (message.type === 'requestRefresh') {
            const key = document.uri.toString();
            if (this.hasUnsavedEditor(key)) {
              await webviewPanel.webview.postMessage({ type: 'refreshError' });
              return;
            }
            this.pendingManual.add(key);
            this.changeRevision.set(
              key,
              (this.changeRevision.get(key) ?? 0) + 1
            );
            await this.refreshDocument(document.uri);
          }
          if (message.type === 'viewerState') {
            const info = this.panelInfo.get(webviewPanel);
            const nextState = readViewerState(message.payload);
            if (info && nextState) {
              info.state = nextState;
              await this.persistWorkspaceViewerPreferences(nextState);
              this.viewerState.updateState(document.uri, info.state, {
                project: this.resolveProject?.(document.uri)
              });
            }
          }
          if (message.type === 'selectionChanged') {
            const info = this.panelInfo.get(webviewPanel);
            const payload = readViewerSelection(message.payload);
            if (info) {
              info.state = {
                ...(info.state ?? { zoom: 1, grid: false, theme: this.theme }),
                ...payload
              };
              this.viewerState.updateState(document.uri, info.state, {
                project: this.resolveProject?.(document.uri)
              });
            }
          }
          if (
            message.type === 'exportPng' &&
            !this.panelInfo.get(webviewPanel)?.partialPage
          ) {
            const payload = asRecord(message.payload);
            const dataUrl = asString(payload?.['dataUrl']);
            if (dataUrl) {
              await this.exportPngSnapshot(document.uri, dataUrl);
            }
          }
          if (
            message.type === 'exportSvg' &&
            !this.panelInfo.get(webviewPanel)?.partialPage
          ) {
            await vscode.commands.executeCommand(
              COMMANDS.exportViewerSvg,
              document.uri
            );
          }
          if (message.type === 'componentSelected') {
            const info = this.panelInfo.get(webviewPanel);
            const payload = asRecord(message.payload);
            const reference = asString(payload?.['reference']);
            if (info) {
              info.state = {
                ...(info.state ?? { zoom: 1, grid: false, theme: this.theme }),
                selectedReference: reference ?? info.state?.selectedReference
              };
              this.viewerState.updateState(document.uri, info.state, {
                project: this.resolveProject?.(document.uri)
              });
            }
          }
          if (message.type === 'requestNativeInnerLayer') {
            const request = asRecord(message.payload);
            const requestId = asString(request?.['requestId']);
            const layer = asString(request?.['layer']);
            const scope = asString(request?.['scope']);
            if (!requestId || requestId.length > 100) return;
            const respond = async (svg?: string): Promise<void> => {
              await webviewPanel.webview.postMessage({
                type: svg
                  ? 'nativeInnerLayerSvg'
                  : 'nativeInnerLayerUnavailable',
                payload: {
                  requestId,
                  ...(svg
                    ? {
                        svg,
                        ...(fullOriginal ? { boardPageCoordinates: true } : {})
                      }
                    : {})
                }
              });
            };
            // Reject webview-forged commands, untrusted workspaces and
            // concurrent exports. Server-owned partial sources are allowed,
            // but only their bounded text is sent to the CLI, never the
            // original board via a partial viewer.
            if (
              this.fileType !== 'board' ||
              !vscode.workspace.isTrusted ||
              !layer ||
              !/^(?:F|B|In(?:[1-9]|[12]\d|30))\.Cu$/.test(layer) ||
              (scope !== undefined && scope !== 'original') ||
              this.pendingNativeLayer.has(webviewPanel)
            ) {
              await respond();
              return;
            }
            const sourcePanel = this.panelInfo.get(webviewPanel);
            // Full-board plotting while PARTIAL is an explicit user action,
            // not a silent fallback that changes the source of an inspection.
            const fullOriginal = scope === 'original';
            if (
              !sourcePanel ||
              sourcePanel.partialBusy ||
              sourcePanel.svgFallback ||
              (fullOriginal &&
                (!sourcePanel.partialPage ||
                  this.hasUnsavedEditor(document.uri.toString())))
            ) {
              await respond();
              return;
            }
            const sourceRevision = sourcePanel.renderRevision;
            const partial = sourcePanel.partialPage;
            this.pendingNativeLayer.add(webviewPanel);
            try {
              const originalStat = fullOriginal
                ? await vscode.workspace.fs.stat(document.uri)
                : undefined;
              const svg = await this.svgFallbackProvider?.(
                document.uri,
                layer,
                fullOriginal ? undefined : partial?.text,
                fullOriginal
              );
              // An externally edited original is no longer the same source
              // whose native full-board plot the user explicitly requested.
              const currentStat = originalStat
                ? await vscode.workspace.fs.stat(document.uri)
                : undefined;
              const originalUnchanged =
                !originalStat ||
                (originalStat.size === currentStat?.size &&
                  originalStat.mtime === currentStat.mtime &&
                  !this.hasUnsavedEditor(document.uri.toString()));
              // Native KiCad may take seconds. A new partial page, a full
              // refresh or a closed panel revokes the old render result.
              const current = this.panelInfo.get(webviewPanel);
              await respond(
                current === sourcePanel &&
                  current.renderRevision === sourceRevision &&
                  current.partialPage === partial &&
                  !current.partialBusy &&
                  originalUnchanged
                  ? svg
                  : undefined
              );
            } catch {
              await respond();
            } finally {
              this.pendingNativeLayer.delete(webviewPanel);
            }
          }
          if (message.type === 'requestSvgFallback') {
            const payload = asRecord(message.payload);
            const requestId = asString(payload?.['requestId']);
            if (!requestId) {
              return;
            }
            if (this.fileType === 'board') {
              await this.requestBoardSvgFallback(
                webviewPanel,
                document.uri,
                requestId
              );
              return;
            }
            // A partial snapshot cannot authorize a full-board CLI export,
            // even when the webview renderer falls back after a paint failure.
            if (this.panelInfo.get(webviewPanel)?.partialPage) {
              await webviewPanel.webview.postMessage({
                type: 'svgFallbackUnavailable',
                payload: { requestId }
              });
              return;
            }

            try {
              const svg = await this.svgFallbackProvider?.(document.uri);
              await webviewPanel.webview.postMessage(
                svg
                  ? {
                      type: 'svgFallback',
                      payload: {
                        requestId,
                        svg
                      }
                    }
                  : {
                      type: 'svgFallbackUnavailable',
                      payload: {
                        requestId
                      }
                    }
              );
            } catch {
              await webviewPanel.webview.postMessage({
                type: 'svgFallbackUnavailable',
                payload: {
                  requestId
                }
              });
            }
          }
        })
      );
      await this.postFile(webviewPanel, document.uri);
    } catch (error) {
      this.viewerState.recordError(document.uri, error, {
        project: this.resolveProject?.(document.uri)
      });
      webviewPanel.webview.html = createViewerErrorHtml(
        path.basename(document.uri.fsPath),
        error,
        webviewPanel.webview.cspSource
      );
    }
  }

  /**
   * Board plots can be expensive. Keep one running per panel and coalesce
   * a burst of saves into the newest queued request. The webview also checks
   * its generation; this host guard prevents late exports of revoked sources.
   * An already-running CLI invocation is not claimed to be cancelled.
   */
  private async requestBoardSvgFallback(
    panel: vscode.WebviewPanel,
    uri: vscode.Uri,
    requestId: string
  ): Promise<void> {
    const info = this.panelInfo.get(panel);
    if (!info) return;
    const key = uri.toString();
    const respond = async (id: string, svg?: string) => {
      if (this.panelInfo.get(panel) !== info) return;
      await panel.webview.postMessage({
        type: svg ? 'svgFallback' : 'svgFallbackUnavailable',
        payload: { requestId: id, ...(svg ? { svg } : {}) }
      });
    };
    const eligible = () =>
      this.panelInfo.get(panel) === info &&
      panel.visible &&
      !info.partialPage &&
      !info.partialBusy &&
      !this.hasUnsavedEditor(key) &&
      !this.fileCache.get(key)?.disabledReason &&
      !this.pendingNativeLayer.has(panel);
    if (!eligible()) {
      await respond(requestId);
      return;
    }
    const request = {
      requestId,
      renderRevision: info.renderRevision,
      changeRevision: this.changeRevision.get(key) ?? 0
    };
    if (info.svgFallback) {
      const superseded = info.svgFallback.next;
      info.svgFallback.next = request;
      if (superseded) await respond(superseded.requestId);
      return;
    }
    const state: NonNullable<PanelInfo['svgFallback']> = { next: request };
    info.svgFallback = state;
    try {
      while (state.next) {
        const current = state.next;
        state.next = undefined;
        const isCurrent = () =>
          eligible() &&
          info.renderRevision === current.renderRevision &&
          (this.changeRevision.get(key) ?? 0) === current.changeRevision;
        let svg: string | undefined;
        if (isCurrent()) {
          try {
            svg = await this.svgFallbackProvider?.(uri);
          } catch {
            // Keep the previous drawing; a CLI failure is not a new plot.
          }
        }
        await respond(
          current.requestId,
          isCurrent() && !state.next ? svg : undefined
        );
      }
    } finally {
      info.svgFallback = undefined;
    }
  }

  /**
   * A watched file can be written in place or atomically replaced. Only open
   * viewer documents are eligible, and hidden panels do not initiate rendering.
   */
  private externalFileChanged(uri: vscode.Uri): void {
    const key = uri.toString();
    if (
      !this.panels.has(key) ||
      !vscode.workspace
        .getConfiguration()
        .get<boolean>(SETTINGS.viewerAutoRefresh, true)
    ) {
      return;
    }
    this.pendingExternal.add(key);
    this.settleRetries.delete(key);
    this.deliveryRetries.delete(key);
    this.changeRevision.set(key, (this.changeRevision.get(key) ?? 0) + 1);
    if (this.hasVisiblePanel(key)) {
      this.scheduleRefresh(uri);
    } else {
      for (const panel of this.panels.get(key) ?? []) {
        const info = this.panelInfo.get(panel);
        if (info) info.pendingRefresh = true;
      }
    }
  }

  private hasUnsavedEditor(key: string): boolean {
    return Boolean(
      vscode.workspace.textDocuments?.some(
        (document) => document.isDirty && document.uri.toString() === key
      )
    );
  }

  private hasVisiblePanel(key: string): boolean {
    return [...(this.panels.get(key) ?? [])].some((panel) => panel.visible);
  }

  private async checkForChangesOnFocus(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    if (
      !this.hasVisiblePanel(key) ||
      !vscode.workspace
        .getConfiguration()
        .get<boolean>(SETTINGS.viewerAutoRefresh, true)
    ) {
      return;
    }
    const rendered = this.lastRendered.get(key);
    try {
      const current = await vscode.workspace.fs.stat(uri);
      if (
        rendered?.mtimeMs !== current.mtime ||
        rendered?.size !== current.size
      ) {
        this.externalFileChanged(uri);
      }
    } catch {
      // A transiently missing or inaccessible source must not erase the
      // last valid viewer image. A future create/change event can recover.
    }
  }

  /** Compare two metadata snapshots without reading the file or rendering. */
  private async isStableFile(uri: vscode.Uri): Promise<boolean> {
    try {
      const before = await vscode.workspace.fs.stat(uri);
      await new Promise<void>((resolve) =>
        setTimeout(resolve, EXTERNAL_FILE_SETTLE_MS)
      );
      const after = await vscode.workspace.fs.stat(uri);
      return before.mtime === after.mtime && before.size === after.size;
    } catch {
      return false;
    }
  }

  private async prepareExternalRefresh(
    uri: vscode.Uri,
    key: string
  ): Promise<boolean> {
    if (!(await this.isStableFile(uri))) {
      // Bounded retries prevent an unstable writer from turning change
      // notifications into indefinite background polling.
      const attempts = this.settleRetries.get(key) ?? 0;
      if (attempts < EXTERNAL_SETTLE_RETRY_LIMIT) {
        try {
          await vscode.workspace.fs.stat(uri);
          this.settleRetries.set(key, attempts + 1);
          this.scheduleRefresh(uri);
        } catch {
          // A deleted source retains the last image until another event.
        }
      }
      return false;
    }
    this.settleRetries.delete(key);
    // Metadata establishes stability, not identity. A real change event
    // can refer to new bytes with the same size and timestamp.
    return true;
  }

  private async readRefreshPayload(
    uri: vscode.Uri,
    key: string,
    external: boolean,
    revision: number
  ): Promise<
    { payload: ViewerPayload; fetched: CachedFilePayload } | undefined
  > {
    if (external) this.invalidateFileCache(uri);
    const payload = await this.buildViewerPayload(uri, external);
    const fetched = this.fileCache.get(key);
    const current = await vscode.workspace.fs.stat(uri);
    if (
      fetched?.mtimeMs !== current.mtime ||
      fetched.size !== current.size ||
      revision !== (this.changeRevision.get(key) ?? 0)
    ) {
      this.invalidateFileCache(uri);
      this.pendingExternal.add(key);
      this.scheduleRefresh(uri);
      return undefined;
    }
    return { payload, fetched };
  }

  private markPanelRefreshPending(panel: vscode.WebviewPanel): void {
    const info = this.panelInfo.get(panel);
    if (info) info.pendingRefresh = true;
  }

  private async publishRefresh(
    uri: vscode.Uri,
    key: string,
    result: { payload: ViewerPayload; fetched: CachedFilePayload },
    external: boolean,
    revision: number
  ): Promise<void> {
    const allPanels = [...(this.panels.get(key) ?? [])];
    const visiblePanels = allPanels.filter((panel) => panel.visible);
    // Even when a sibling is visible and updated, the hidden viewer must
    // receive the same design revision when it is next revealed.
    for (const panel of allPanels) {
      if (!panel.visible) this.markPanelRefreshPending(panel);
    }
    if (!visiblePanels.length || (external && this.hasUnsavedEditor(key))) {
      for (const panel of allPanels) this.markPanelRefreshPending(panel);
      return;
    }
    const project = this.resolveProject?.(uri);
    this.viewerState.beginReload(uri, { project });
    this.onViewerReload?.(uri, project);
    let deliveredToAll = true;
    for (const panel of visiblePanels) {
      const info = this.panelInfo.get(panel);
      if (info) {
        info.partialPage = undefined;
        // Fail closed before dispatch, even when delivery later fails.
        info.renderRevision += 1;
      }
      const delivered = await panel.webview.postMessage({
        type: 'refresh',
        payload: {
          ...result.payload,
          partialPreview: null,
          restoreState: this.withWorkspaceViewerPreferences(
            uri,
            this.panelInfo.get(panel)?.state
          )
        }
      });
      if (!delivered) {
        deliveredToAll = false;
        this.markPanelRefreshPending(panel);
      } else if (info) {
        info.pendingRefresh = false;
      }
    }
    if (!deliveredToAll) {
      // An undelivered message is not a displayed source revision. Keep
      // the old image and retry finitely; later focus can recover.
      this.pendingExternal.add(key);
      const retries = this.deliveryRetries.get(key) ?? 0;
      if (retries < WEBVIEW_DELIVERY_RETRY_LIMIT) {
        this.deliveryRetries.set(key, retries + 1);
        this.scheduleRefresh(uri);
      }
      return;
    }
    this.deliveryRetries.delete(key);
    this.lastRendered.set(key, {
      mtimeMs: result.fetched.mtimeMs,
      size: result.fetched.size,
      contentDigest: result.fetched.contentDigest
    });
    if (revision === (this.changeRevision.get(key) ?? 0)) {
      this.pendingExternal.delete(key);
    }
  }

  private skipDisabledAutomaticRefresh(
    key: string,
    automatic: boolean
  ): boolean {
    if (
      !automatic ||
      vscode.workspace
        .getConfiguration()
        .get<boolean>(SETTINGS.viewerAutoRefresh, true)
    ) {
      return false;
    }
    // A queued watcher/save event is not an explicit request. Do not let it
    // deliver a newer drawing after the user switches to manual-only mode.
    this.pendingExternal.delete(key);
    this.settleRetries.delete(key);
    this.deliveryRetries.delete(key);
    return true;
  }

  protected async refreshDocument(
    uri: vscode.Uri,
    scheduled = false
  ): Promise<void> {
    const key = uri.toString();
    if (!this.hasVisiblePanel(key) || this.refreshing.has(key)) return;
    const manual = this.pendingManual.has(key);
    const external = this.pendingExternal.has(key);
    const automatic = !manual && (scheduled || external);
    if (this.skipDisabledAutomaticRefresh(key, automatic)) return;
    if ((external || manual) && this.hasUnsavedEditor(key)) {
      // Preserve unsaved editor contents; the save hook retries the update.
      return;
    }
    const revision = this.changeRevision.get(key) ?? 0;
    this.refreshing.add(key);
    this.pendingManual.delete(key);
    try {
      if (manual) this.invalidateFileCache(uri);
      if (external && !(await this.prepareExternalRefresh(uri, key))) {
        if (manual) this.pendingManual.add(key);
        return;
      }
      if (this.skipDisabledAutomaticRefresh(key, automatic)) return;
      const result = await this.readRefreshPayload(
        uri,
        key,
        external || manual,
        revision
      );
      if (this.skipDisabledAutomaticRefresh(key, automatic)) return;
      if (!result) {
        if (manual && this.panels.has(key)) this.pendingManual.add(key);
        return;
      }
      if (external && !manual && this.hasDeliveredSource(key, result.fetched)) {
        this.pendingExternal.delete(key);
        return;
      }
      await this.publishRefresh(uri, key, result, external || manual, revision);
    } catch (error) {
      await this.handleRefreshError(uri, key, error, manual, external);
    } finally {
      this.refreshing.delete(key);
      if (revision !== (this.changeRevision.get(key) ?? 0)) {
        this.scheduleRefresh(uri);
      }
    }
  }

  private hasDeliveredSource(key: string, fetched: CachedFilePayload): boolean {
    const delivered = this.lastRendered.get(key);
    const pendingVisible = [...(this.panels.get(key) ?? [])].some(
      (panel) => panel.visible && this.panelInfo.get(panel)?.pendingRefresh
    );
    return (
      !pendingVisible &&
      fetched.contentDigest !== undefined &&
      delivered?.contentDigest === fetched.contentDigest &&
      delivered.mtimeMs === fetched.mtimeMs &&
      delivered.size === fetched.size
    );
  }

  private async handleRefreshError(
    uri: vscode.Uri,
    key: string,
    error: unknown,
    manual: boolean,
    external: boolean
  ): Promise<void> {
    if (manual || !external) {
      this.viewerState.recordError(uri, error, {
        project: this.resolveProject?.(uri)
      });
    }
    if (manual) {
      this.invalidateFileCache(uri);
      // Deliver sequentially to avoid an unbounded fan-out of webview work.
      for (const panel of this.panels.get(key) ?? []) {
        if (panel.visible) {
          await panel.webview.postMessage({ type: 'refreshError' });
        }
      }
    } else if (!external) {
      throw error;
    }
    // Incomplete external writes retain the previous valid image until
    // the next event or focus; never retry a failing read indefinitely.
    this.invalidateFileCache(uri);
  }

  private scheduleRefresh(uri: vscode.Uri): void {
    const key = uri.toString();
    const existing = this.refreshDebounce.get(key);
    if (existing) {
      clearTimeout(existing);
    }
    this.refreshDebounce.set(
      key,
      setTimeout(() => {
        this.refreshDebounce.delete(key);
        void this.refreshDocument(uri, true);
      }, WEBVIEW_MESSAGE_DEBOUNCE_MS)
    );
  }

  private watchOpenViewerFile(uri: vscode.Uri): void {
    const key = uri.toString();
    if (this.fileWatchers.has(key)) return;
    const local = !uri.scheme || uri.scheme === 'file';
    const folder = local
      ? vscode.Uri.file(path.dirname(uri.fsPath))
      : vscode.Uri.joinPath(uri, '..');
    const fileName = path.basename(uri.fsPath);
    // A string glob relies on ambient workspace watchers, whose event
    // readiness can lag a newly opened fixture. Request a precise non-
    // recursive watch while this file is actually open.
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, fileName)
    );
    const notify = (changed: vscode.Uri): void => {
      if (changed.toString() === key) this.externalFileChanged(uri);
    };
    this.fileWatchers.set(key, {
      watcher,
      listeners: [
        watcher.onDidChange(notify),
        watcher.onDidCreate(notify),
        watcher.onDidDelete(notify)
      ]
    });
  }

  private stopWatchingViewerFile(key: string): void {
    const active = this.fileWatchers.get(key);
    if (!active) return;
    active.listeners.forEach((listener) => listener.dispose());
    active.watcher.dispose();
    this.fileWatchers.delete(key);
  }

  private stopWatchingViewerFiles(): void {
    for (const key of this.fileWatchers.keys()) {
      this.stopWatchingViewerFile(key);
    }
  }

  /**
   * Read-only, explicit opt-in for a bounded, visibly incomplete PCB preview.
   * Never replaces, saves, exports or manufactures the source KiCad document.
   */
  private async requestPartialPreview(
    panel: vscode.WebviewPanel,
    uri: vscode.Uri,
    raw: unknown
  ): Promise<void> {
    const info = this.panelInfo.get(panel);
    if (this.fileType !== 'board' || !info || info.partialBusy) return;
    info.partialBusy = true;
    try {
      const request = asRecord(raw);
      const action = asString(request?.['action']);
      if (action !== 'start' && action !== 'next') {
        throw new Error(
          'Choose a preview region or load another bounded page.'
        );
      }
      const stat = await vscode.workspace.fs.stat(uri);
      if (
        stat.size <= VIEWER_DEFAULT_LARGE_FILE_THRESHOLD_BYTES ||
        stat.size > MAX_PARTIAL_SOURCE_BYTES
      ) {
        throw new Error(
          'Partial preview is offered for PCB files between 10 and 80 MiB.'
        );
      }
      if (this.hasUnsavedEditor(uri.toString())) {
        throw new Error(
          'Save open source edits before starting a read-only preview.'
        );
      }
      const oldPage = info.partialPage;
      // Reject invalid region geometry before reading a potentially 80 MiB
      // board; no source string is needed for an explicitly supplied window.
      const explicitBounds =
        action === 'start' && request?.['bounds'] !== undefined
          ? readBoundedPcbViewport(request['bounds'], '')
          : undefined;
      if (action === 'next' && !oldPage) {
        throw new Error(
          'Start a partial preview region before loading its next page.'
        );
      }
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.length !== stat.size) {
        throw new Error('The PCB changed during preview loading. Try again.');
      }
      const latest = await vscode.workspace.fs.stat(uri);
      if (latest.mtime !== stat.mtime || latest.size !== stat.size) {
        throw new Error('The PCB changed during preview loading. Try again.');
      }
      const source = Buffer.from(bytes).toString('utf8');
      const bounds =
        action === 'next'
          ? oldPage!.viewport
          : (explicitBounds ?? readBoundedPcbViewport(undefined, source));
      const page = selectBoundedPcbPreview(source, {
        viewport: bounds,
        maxBytes: 2 * 1024 * 1024,
        ...(action === 'next'
          ? {
              cursor: oldPage!.nextCursor,
              continuationToken: oldPage!.continuationToken
            }
          : {})
      });
      if (!page.madeProgress) {
        throw new Error(
          'No more bounded geometry fits this region. The preview is still incomplete.'
        );
      }
      const snapshot =
        action === 'next' ? rebuildAccumulatedPcbPreview(source, page) : page;
      const confirmed = await vscode.workspace.fs.stat(uri);
      if (confirmed.mtime !== stat.mtime || confirmed.size !== stat.size) {
        throw new Error('The PCB changed during preview loading. Try again.');
      }
      // Invalidate in-flight native plots before publishing a newer page.
      // The UI only receives geometry subsets (never the original large source).
      info.renderRevision += 1;
      const accepted = await panel.webview.postMessage({
        type: 'refresh',
        payload: {
          fileName: path.basename(uri.fsPath),
          base64: Buffer.from(snapshot.text, 'utf8').toString('base64'),
          disabledReason: '',
          theme: this.theme,
          fallbackBackground: resolveViewerFallbackBackground(
            this.fileType,
            this.theme
          ),
          metadata: this.buildViewerMetadata(uri, snapshot.text),
          restoreState: this.withWorkspaceViewerPreferences(uri, info.state),
          partialPreview: {
            warning: snapshot.warning,
            viewport: snapshot.viewport,
            included: snapshot.included,
            remaining: snapshot.remainingAfterPage,
            // Source declaration counts, not proof of zone fill or
            // that a declared zone intersects this viewport.
            omittedSourceZones: snapshot.sourceObjects['zone'] ?? 0,
            omittedZonesByLayer: snapshot.omittedZonesByLayer,
            // Source outline intersections only, never actual zone fill.
            omittedZoneOutlinesInViewportByLayer:
              snapshot.omittedZoneOutlinesInViewportByLayer,
            unclassifiedZoneOutlinesByLayer:
              snapshot.unclassifiedZoneOutlinesByLayer,
            hasNextPage: page.hasNextPage
          }
        }
      });
      if (!accepted || !this.panelInfo.has(panel)) {
        throw new Error('Preview panel is not available.');
      }
      // Keep the cursor AND the exact accumulated source that was displayed.
      // Native one-layer plots must match the visible bounded page set.
      info.partialPage = snapshot;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Partial preview failed.';
      if (
        info.partialPage &&
        (message.startsWith('Preview continuation is stale:') ||
          message.startsWith('The PCB changed during preview loading.'))
      ) {
        // The displayed snapshot is no longer tied to current source bytes.
        // Restore metadata-only rather than silently keeping stale copper.
        info.partialPage = undefined;
        this.invalidateFileCache(uri);
        try {
          await this.refreshDocument(uri);
        } catch {
          // Preserve the explicit stale-source warning if reload fails.
        }
      }
      await panel.webview.postMessage({
        type: 'partialPreviewError',
        payload: { message }
      });
    } finally {
      info.partialBusy = false;
    }
  }

  private async postFile(
    panel: vscode.WebviewPanel,
    uri: vscode.Uri
  ): Promise<void> {
    const payload = await this.buildViewerPayload(uri);
    panel.webview.html = createKiCanvasViewerHtml({
      title: this.viewerTitle,
      fileName: payload.fileName,
      fileType: this.fileType,
      status: 'Opening interactive renderer...',
      cspSource: panel.webview.cspSource,
      kicanvasUri: kicanvasUri(this.context, panel.webview),
      viewerCssUri: viewerCssUri(this.context, panel.webview),
      base64: payload.base64,
      disabledReason: payload.disabledReason,
      theme: payload.theme,
      fallbackBackground: payload.fallbackBackground,
      ...(payload.metadata ? { metadata: payload.metadata } : {}),
      ...(payload.restoreState ? { restoreState: payload.restoreState } : {})
    });
    const renderedKey = uri.toString();
    const cached = this.fileCache.get(renderedKey);
    // Another panel may still show an older source: opening this panel
    // must not advance the shared last-rendered marker prematurely.
    if (cached && !this.lastRendered.has(renderedKey)) {
      this.lastRendered.set(renderedKey, {
        mtimeMs: cached.mtimeMs,
        size: cached.size,
        contentDigest: cached.contentDigest
      });
    }
  }

  private async buildViewerPayload(
    uri: vscode.Uri,
    validateExternalSource = false
  ): Promise<ViewerPayload> {
    const cacheKey = uri.toString();
    const fileName = path.basename(uri.fsPath);
    const stat = await vscode.workspace.fs.stat(uri);
    const mtimeMs = stat.mtime;
    const cached = this.fileCache.get(cacheKey);
    if (isCurrentCacheEntry(cached, mtimeMs, stat.size)) {
      return this.toViewerPayload(uri, fileName, cached);
    }

    const largeFileThresholdBytes = Math.max(
      1,
      vscode.workspace
        .getConfiguration()
        .get<number>(
          SETTINGS.viewerLargeFileThresholdBytes,
          VIEWER_DEFAULT_LARGE_FILE_THRESHOLD_BYTES
        )
    );
    const canInline = stat.size <= largeFileThresholdBytes;
    const bytes = canInline
      ? stat.size > PROGRESS_INLINE_WARNING_BYTES
        ? await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Loading ${fileName}`
            },
            async () => vscode.workspace.fs.readFile(uri)
          )
        : await vscode.workspace.fs.readFile(uri)
      : undefined;
    const text = bytes
      ? Buffer.from(bytes).toString('utf8')
      : await readTextPrefix(uri, LARGE_FILE_METADATA_BYTES);
    if (
      validateExternalSource &&
      canInline &&
      !isCompleteKiCadFile(text ?? '', this.fileType)
    ) {
      // External writers may pause after truncating a file. Never replace
      // a usable image with an obviously incomplete source.
      throw new Error('External KiCad source is incomplete.');
    }
    const renderLimitation =
      canInline && text
        ? this.getInteractiveRenderLimitation(uri, text)
        : undefined;
    const nextPayload: CachedFilePayload = {
      base64: bytes && !renderLimitation ? bufferToBase64(bytes) : '',
      disabledReason: canInline
        ? (renderLimitation ?? '')
        : `Interactive render is disabled for files larger than ${(largeFileThresholdBytes / 1024 / 1024).toFixed(0)} MB. Metadata is still available in the side panel.`,
      mtimeMs,
      size: stat.size,
      // No whole-file hash for the oversized/metadata-only path.
      contentDigest: bytes
        ? createHash('sha256').update(bytes).digest('hex')
        : undefined,
      metadata: text ? this.buildViewerMetadata(uri, text) : undefined
    };
    this.fileCache.set(cacheKey, nextPayload);

    return this.toViewerPayload(uri, fileName, nextPayload);
  }

  private toViewerPayload(
    uri: vscode.Uri,
    fileName: string,
    source: CachedFilePayload
  ): ViewerPayload {
    const restoreState = this.withWorkspaceViewerPreferences(
      uri,
      this.viewerState.getState(uri)
    );
    return {
      fileName,
      base64: source.base64,
      disabledReason: source.disabledReason,
      theme: this.theme,
      fallbackBackground: resolveViewerFallbackBackground(
        this.fileType,
        this.theme
      ),
      ...(source.metadata ? { metadata: source.metadata } : {}),
      ...(restoreState ? { restoreState } : {})
    };
  }

  private withWorkspaceViewerPreferences(
    _uri: vscode.Uri,
    state: ViewerState | undefined
  ): ViewerState {
    const fallbackCollapsed = state?.toolsPanelCollapsed ?? true;
    return {
      zoom: 1,
      grid: false,
      theme: this.theme,
      ...(state ?? {}),
      toolsPanelCollapsed:
        this.context.workspaceState?.get<boolean>(
          VIEWER_TOOLS_PANEL_COLLAPSED_KEY,
          fallbackCollapsed
        ) ?? fallbackCollapsed
    };
  }

  private async persistWorkspaceViewerPreferences(
    state: ViewerState
  ): Promise<void> {
    const workspaceState = this.context.workspaceState;
    if (
      typeof state.toolsPanelCollapsed !== 'boolean' ||
      !workspaceState?.update
    ) {
      return;
    }
    const current = workspaceState.get<boolean>(
      VIEWER_TOOLS_PANEL_COLLAPSED_KEY
    );
    if (current === state.toolsPanelCollapsed) {
      return;
    }
    if (typeof current === 'undefined' && state.toolsPanelCollapsed === true) {
      return;
    }
    await workspaceState.update(
      VIEWER_TOOLS_PANEL_COLLAPSED_KEY,
      state.toolsPanelCollapsed
    );
  }

  private invalidateFileCache(uri: vscode.Uri): void {
    this.fileCache.delete(uri.toString());
  }

  private trackPanel(uri: vscode.Uri, panel: vscode.WebviewPanel): void {
    const key = uri.toString();
    const set = this.panels.get(key) ?? new Set<vscode.WebviewPanel>();
    set.add(panel);
    this.panels.set(key, set);
    this.watchOpenViewerFile(uri);
    this.panelInfo.set(panel, {
      uri,
      pendingRefresh: false,
      renderRevision: 0,
      state: this.withWorkspaceViewerPreferences(
        uri,
        this.viewerState.getState(uri)
      )
    });
  }

  private untrackPanel(uri: vscode.Uri, panel: vscode.WebviewPanel): void {
    const key = uri.toString();
    this.readyPanels.delete(panel);
    const set = this.panels.get(key);
    if (set) {
      set.delete(panel);
      if (!set.size) {
        this.pendingReferenceFocus.delete(key);
        this.panels.delete(key);
        this.stopWatchingViewerFile(key);
        const refresh = this.refreshDebounce.get(key);
        if (refresh) clearTimeout(refresh);
        this.refreshDebounce.delete(key);
        this.pendingExternal.delete(key);
        this.pendingManual.delete(key);
        this.settleRetries.delete(key);
        this.deliveryRetries.delete(key);
        this.changeRevision.delete(key);
        this.fileCache.delete(key);
        this.lastRendered.delete(key);
      }
      if (!this.panels.size) {
        this.stopWatchingViewerFiles();
      }
    }
    const info = this.panelInfo.get(panel);
    if (info?.releaseTimer) {
      clearTimeout(info.releaseTimer);
    }
    this.panelInfo.delete(panel);
  }

  private async exportPngSnapshot(
    uri: vscode.Uri,
    dataUrl: string
  ): Promise<void> {
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(
        path.join(
          path.dirname(uri.fsPath),
          `${path.parse(uri.fsPath).name}-viewer.png`
        )
      ),
      filters: {
        PNG: ['png']
      }
    });
    if (!saveUri) {
      return;
    }

    try {
      await vscode.workspace.fs.writeFile(saveUri, parsePngDataUrl(dataUrl));
      void vscode.window.showInformationMessage(
        `Saved viewer snapshot to ${path.basename(saveUri.fsPath)}.`
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : 'Invalid PNG snapshot payload.'
      );
    }
  }
}

function isCurrentCacheEntry(
  cached: CachedFilePayload | undefined,
  mtimeMs: number,
  size: number
): cached is CachedFilePayload {
  return cached?.mtimeMs === mtimeMs && cached.size === size;
}

/**
 * Bounded structural guard for intermediate writes. Check the root and
 * parentheses without allocating a second parsed design; KiCanvas owns full
 * syntax validation.
 */
function isCompleteKiCadFile(
  source: string,
  fileType: 'schematic' | 'board'
): boolean {
  const header = fileType === 'board' ? '(kicad_pcb' : '(kicad_sch';
  const trimmed = source.trim();
  if (!trimmed.startsWith(header) || !trimmed.endsWith(')')) return false;
  return hasSingleRoot(trimmed);
}

function hasSingleRoot(source: string): boolean {
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === ';') {
      index = source.indexOf('\n', index);
      if (index < 0) return false;
    } else if (ch === '"') {
      index = findQuotedEnd(source, index);
      if (index < 0) return false;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      // The first root close must be the final non-whitespace character.
      if (depth === 0) return index === source.length - 1;
    }
  }
  return false;
}

function findQuotedEnd(source: string, start: number): number {
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') {
      index += 1;
    } else if (source[index] === '"') {
      return index;
    }
  }
  return -1;
}

const BUILTIN_DEFAULT_BACKGROUNDS = {
  board: 'rgb(0, 16, 35)',
  schematic: 'rgb(245, 244, 239)'
} as const;

const BUILTIN_CLASSIC_BACKGROUNDS = {
  board: 'rgb(0, 0, 0)',
  schematic: 'rgb(255, 255, 255)'
} as const;

function resolveViewerFallbackBackground(
  fileType: 'schematic' | 'board',
  theme: string
): string {
  if (fileType === 'board') {
    return (
      readKiCadEditorBackground('board') ?? BUILTIN_DEFAULT_BACKGROUNDS.board
    );
  }

  if (theme !== 'kicad') {
    return '';
  }

  return (
    readKiCadEditorBackground('schematic') ??
    BUILTIN_DEFAULT_BACKGROUNDS.schematic
  );
}

function readKiCadEditorBackground(
  fileType: 'schematic' | 'board'
): string | undefined {
  const configDir = resolveKiCadConfigDir();
  if (!configDir) {
    return undefined;
  }

  const settingsFile = path.join(
    configDir,
    fileType === 'board' ? 'pcbnew.json' : 'eeschema.json'
  );
  const settings = readJsonRecord(settingsFile);
  const appearance = asRecord(settings?.['appearance']);
  const selectedTheme =
    asString(appearance?.['color_theme']) ?? '_builtin_default';

  if (selectedTheme === '_builtin_default') {
    return BUILTIN_DEFAULT_BACKGROUNDS[fileType];
  }

  if (selectedTheme === '_builtin_classic') {
    return BUILTIN_CLASSIC_BACKGROUNDS[fileType];
  }

  const themeFile = path.join(configDir, 'colors', `${selectedTheme}.json`);
  const themeRecord = readJsonRecord(themeFile);
  const section = asRecord(
    themeRecord?.[fileType === 'board' ? 'board' : 'schematic']
  );
  const background = asString(section?.['background']);
  return background ?? BUILTIN_DEFAULT_BACKGROUNDS[fileType];
}

function resolveKiCadConfigDir(): string | undefined {
  const os = process.platform;
  let root: string;

  if (os === 'win32') {
    const appData = process.env['APPDATA'];
    if (!appData) {
      return undefined;
    }
    root = path.join(appData, 'kicad');
  } else if (os === 'darwin') {
    const home = process.env['HOME'];
    if (!home) {
      return undefined;
    }
    root = path.join(home, 'Library', 'Preferences', 'kicad');
  } else {
    // Linux / other POSIX
    const configHome =
      process.env['XDG_CONFIG_HOME'] ??
      path.join(process.env['HOME'] ?? '', '.config');
    root = path.join(configHome, 'kicad');
  }

  if (!fs.existsSync(root)) {
    return undefined;
  }

  const versions = fs
    .readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && /^\d+(?:\.\d+)*$/.test(entry.name)
    )
    .map((entry) => entry.name)
    .sort(compareKiCadVersionsDescending);

  const latest = versions[0];
  return latest ? path.join(root, latest) : undefined;
}

function compareKiCadVersionsDescending(left: string, right: string): number {
  const leftParts = left.split('.').map((part) => Number(part));
  const rightParts = right.split('.').map((part) => Number(part));
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index] ?? 0;
    const rightPart = rightParts[index] ?? 0;
    if (leftPart !== rightPart) {
      return rightPart - leftPart;
    }
  }

  return 0;
}

function readJsonRecord(filePath: string): Record<string, unknown> | undefined {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return asRecord(JSON.parse(raw)) ?? undefined;
  } catch {
    return undefined;
  }
}

async function readTextPrefix(
  uri: vscode.Uri,
  maxBytes: number
): Promise<string | undefined> {
  if (!uri.scheme || uri.scheme === 'file') {
    return readFilePrefix(uri.fsPath, maxBytes);
  }
  const stat = await vscode.workspace.fs.stat(uri);
  if (stat.size > maxBytes) {
    return undefined;
  }
  const bytes = await vscode.workspace.fs.readFile(uri);
  return Buffer.from(bytes).toString('utf8');
}

async function readFilePrefix(
  filePath: string,
  maxBytes: number
): Promise<string> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const result = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, result.bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

function readBoundedPcbViewport(
  input: unknown,
  source: string
): PcbPreviewBounds {
  const payload = asRecord(input);
  if (payload) {
    const values = ['minX', 'maxX', 'minY', 'maxY'].map((key) => payload[key]);
    if (
      !values.every(
        (value) => typeof value === 'number' && Number.isFinite(value)
      )
    ) {
      throw new Error(
        'Enter four finite PCB region coordinates in millimeters.'
      );
    }
    const [minX, maxX, minY, maxY] = values as number[];
    if (
      minX === undefined ||
      maxX === undefined ||
      minY === undefined ||
      maxY === undefined
    ) {
      throw new Error('Region coordinates are required.');
    }
    if (
      minX >= maxX ||
      minY >= maxY ||
      maxX - minX > 250 ||
      maxY - minY > 250
    ) {
      throw new Error(
        'Choose a positive PCB region no larger than 250 x 250 mm.'
      );
    }
    return { minX, maxX, minY, maxY };
  }

  // First-footprint fallback is a convenience, never a complete-board bound.
  const origin =
    /\(footprint\b[^\n]*[\s\S]{0,1200}?\(at\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/.exec(
      source
    );
  if (!origin) throw new Error('Enter a bounded PCB region to preview.');
  const x = Number(origin[1]);
  const y = Number(origin[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('Unable to determine an initial PCB footprint position.');
  }
  return { minX: x - 45, maxX: x + 45, minY: y - 45, maxY: y + 50 };
}

function parsePngDataUrl(value: unknown): Buffer {
  if (typeof value !== 'string') {
    throw new Error('Invalid PNG snapshot payload.');
  }

  const prefix = 'data:image/png;base64,';
  if (!value.startsWith(prefix)) {
    throw new Error('Only PNG data URLs can be saved from the viewer.');
  }

  const encoded = value.slice(prefix.length);
  if (Buffer.byteLength(encoded, 'base64') > MAX_PNG_EXPORT_BYTES) {
    throw new Error('PNG snapshot exceeds the 20 MB safety limit.');
  }

  const decoded = Buffer.from(encoded, 'base64');
  if (decoded.length > MAX_PNG_EXPORT_BYTES) {
    throw new Error('PNG snapshot exceeds the 20 MB safety limit.');
  }
  if (decoded.subarray(0, 8).toString('hex') !== PNG_SIGNATURE) {
    throw new Error('Invalid PNG snapshot payload.');
  }

  return decoded;
}

const VIEWER_OUTBOUND_MESSAGE_TYPES = [
  'ready',
  'openInKiCad',
  'requestRefresh',
  'openSchematicSheet',
  'viewerState',
  'selectionChanged',
  'exportPng',
  'exportSvg',
  'componentSelected',
  'requestSvgFallback',
  'requestNativeInnerLayer',
  'requestPartialPreview'
];

function readViewerState(value: unknown): ViewerState | undefined {
  const payload = asRecord(value);
  if (!payload) {
    return undefined;
  }
  const zoom = asNumber(payload?.['zoom']);
  const grid = payload?.['grid'];
  const theme = asString(payload?.['theme']);
  if (zoom === undefined || typeof grid !== 'boolean' || !theme) {
    return undefined;
  }

  const selectedArea = readSelectedArea(payload['selectedArea']);
  const activeLayers = readStringArray(payload['activeLayers']);
  const engine = readViewerEngineState(payload['engine']);
  const toolsPanelCollapsed = payload['toolsPanelCollapsed'];
  const toolbarCollapsed = payload['toolbarCollapsed'];
  const focusedLayer = asString(payload['focusedLayer']);
  const layerMode = payload['layerMode'];
  return {
    zoom,
    grid,
    theme,
    ...(typeof toolsPanelCollapsed === 'boolean'
      ? { toolsPanelCollapsed }
      : {}),
    ...(typeof toolbarCollapsed === 'boolean' ? { toolbarCollapsed } : {}),
    ...(engine ? { engine } : {}),
    ...(typeof payload['selectedReference'] === 'string'
      ? { selectedReference: payload['selectedReference'] }
      : {}),
    ...(typeof payload['selectedSheet'] === 'string'
      ? { selectedSheet: payload['selectedSheet'] }
      : {}),
    ...(selectedArea ? { selectedArea } : {}),
    ...(activeLayers ? { activeLayers } : {}),
    ...(focusedLayer ? { focusedLayer } : {}),
    ...(layerMode === 'normal' || layerMode === 'dim' || layerMode === 'solo'
      ? { layerMode }
      : {}),
    ...(typeof payload['zoneFillsVisible'] === 'boolean'
      ? { zoneFillsVisible: payload['zoneFillsVisible'] }
      : {})
  };
}

function readViewerSelection(value: unknown): Partial<ViewerState> {
  const payload = asRecord(value);
  if (!payload) {
    return {};
  }

  const selectedArea = readSelectedArea(payload['selectedArea']);
  const activeLayers = readStringArray(payload['activeLayers']);
  return {
    ...(typeof payload['selectedReference'] === 'string'
      ? { selectedReference: payload['selectedReference'] }
      : {}),
    ...(selectedArea ? { selectedArea } : {}),
    ...(activeLayers ? { activeLayers } : {})
  };
}

function readViewerEngineState(value: unknown): ViewerState['engine'] {
  const payload = asRecord(value);
  if (!payload || !isViewerEngineKind(payload['kind'])) {
    return undefined;
  }
  const reason = asString(payload['reason']);
  return createViewerEngineState(payload['kind'], reason);
}

function readSelectedArea(value: unknown):
  | {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const x1 = asNumber(value['x1']);
  const y1 = asNumber(value['y1']);
  const x2 = asNumber(value['x2']);
  const y2 = asNumber(value['y2']);
  if (
    x1 === undefined ||
    y1 === undefined ||
    x2 === undefined ||
    y2 === undefined
  ) {
    return undefined;
  }
  return { x1, y1, x2, y2 };
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((entry): entry is string => typeof entry === 'string');
}
