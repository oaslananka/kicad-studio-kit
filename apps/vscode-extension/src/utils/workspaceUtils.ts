import * as vscode from 'vscode';
import { findFirstWorkspaceFile } from './pathUtils';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  collectWorkspaceFiles,
  discoveryRootForProject
} from '../workspace/projectDiscovery';

/**
 * Returns the resource of the active VS Code tab. In a custom webview editor,
 * activeTextEditor can still refer to a different, previously focused text
 * editor; that stale URI must not override the user's visible KiCad tab.
 */
export function getActiveResourceUri(): vscode.Uri | undefined {
  const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab?.input as
    { uri?: vscode.Uri } | undefined;
  return activeTab?.uri ?? vscode.window.activeTextEditor?.document.uri;
}

/**
 * Resolve a target file for a command that operates on a specific file type.
 * Priority: explicit argument → active editor → first workspace match.
 */
export async function resolveTargetFile(
  resource: vscode.Uri | undefined,
  extname: string,
  options: { projectRoot?: string | undefined } = {}
): Promise<string | undefined> {
  if (resource?.fsPath.endsWith(extname)) {
    return resource.fsPath;
  }
  const active = getActiveResourceUri();
  if (
    active?.fsPath.endsWith(extname) &&
    (!options.projectRoot ||
      belongsToProjectRoot(options.projectRoot, active.fsPath))
  ) {
    return active.fsPath;
  }
  if (options.projectRoot) {
    return findFirstProjectFile(options.projectRoot, extname);
  }
  return findFirstWorkspaceFile('**/*' + extname);
}

async function findFirstProjectFile(
  rootPath: string,
  extname: string
): Promise<string | undefined> {
  const resolvedRoot = path.resolve(rootPath);
  const files = await collectWorkspaceFiles(
    discoveryRootForProject(resolvedRoot),
    (name) => path.extname(name).toLowerCase() === extname.toLowerCase(),
    { projectRoot: resolvedRoot }
  );
  return files[0];
}

function isWithinDirectory(rootPath: string, filePath: string): boolean {
  const relative = path.relative(
    path.resolve(rootPath),
    path.resolve(filePath)
  );
  return (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

function belongsToProjectRoot(rootPath: string, filePath: string): boolean {
  const resolvedRoot = path.resolve(rootPath);
  let currentPath = path.dirname(path.resolve(filePath));
  if (!isWithinDirectory(resolvedRoot, currentPath)) return false;
  while (isWithinDirectory(resolvedRoot, currentPath)) {
    if (directoryHasProjectFile(currentPath)) {
      return path.relative(resolvedRoot, currentPath) === '';
    }
    const parent = path.dirname(currentPath);
    if (parent === currentPath) {
      break;
    }
    currentPath = parent;
  }
  return true;
}

function directoryHasProjectFile(directoryPath: string): boolean {
  try {
    return fs
      .readdirSync(directoryPath, { withFileTypes: true })
      .some(
        (entry) =>
          entry.isFile() &&
          path.extname(entry.name).toLowerCase() === '.kicad_pro'
      );
  } catch {
    return false;
  }
}

/**
 * Check whether the current workspace contains a KiCad project file with
 * variant definitions.
 */
export async function workspaceHasVariants(
  projectFile: string | undefined
): Promise<boolean> {
  if (!projectFile) {
    return false;
  }
  try {
    const parsed = JSON.parse(
      await fs.promises.readFile(projectFile, 'utf8')
    ) as {
      variants?: unknown[];
      design_variants?: unknown[];
    };
    return (
      (Array.isArray(parsed.variants) && parsed.variants.length > 0) ||
      (Array.isArray(parsed.design_variants) &&
        parsed.design_variants.length > 0)
    );
  } catch {
    return false;
  }
}
