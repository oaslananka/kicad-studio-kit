import * as vscode from 'vscode';
import type { TuningProfile, ViewerMetadata } from '../types';
import { BaseKiCanvasEditorProvider } from './baseKiCanvasEditorProvider';
import { extractPcbLayers } from './viewer/pcbLayerMetadata';

export class PcbEditorProvider extends BaseKiCanvasEditorProvider {
  protected override readonly fileExtension = '.kicad_pcb';
  protected override readonly fileType = 'board' as const;
  protected override readonly viewerTitle = 'KiCad Studio PCB Viewer';

  protected override buildViewerMetadata(
    _uri: vscode.Uri,
    text: string
  ): ViewerMetadata | undefined {
    return {
      layers: extractPcbLayers(text),
      tuningProfiles: this.extractTuningProfiles(text)
    };
  }

  private extractTuningProfiles(pcbContent: string): TuningProfile[] {
    const profiles = [
      ...pcbContent.matchAll(/\(\s*tuning_profile([\s\S]*?)\)\s*\)/g)
    ];
    return profiles.map((match, index) => {
      const block = match[1] ?? '';
      return {
        name: readToken(block, 'name') ?? `Profile ${index + 1}`,
        layer: readToken(block, 'layer'),
        impedance: readToken(block, 'impedance'),
        propagationSpeed:
          readToken(block, 'propagation_speed') ?? readToken(block, 'velocity'),
        raw: block.replace(/\s+/g, ' ').trim()
      };
    });
  }
}

function readToken(block: string, key: string): string | undefined {
  return block
    .match(new RegExp(`\\(\\s*${key}\\s+"?([^\\)"]+)"?\\s*\\)`))?.[1]
    ?.trim();
}
