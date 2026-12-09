import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ProjectContext } from '../types';
import { collectWorkspaceFiles } from './projectDiscovery';

export const ACTIVE_PROJECT_STORAGE_KEY = 'kicadstudio.activeProjectId';

interface ActiveProjectPickOptions {
  requestedProjectId?: string | undefined;
  previousActiveProjectId?: string | undefined;
  persistedActiveProjectId?: string | undefined;
  activeResourcePath?: string | undefined;
}

export async function discoverKiCadProjects(
  workspaceFolders: readonly vscode.WorkspaceFolder[] | undefined
): Promise<ProjectContext[]> {
  const folders = workspaceFolders ?? [];
  const projects: ProjectContext[] = [];

  for (const folder of folders) {
    const workspaceFolder = path.resolve(folder.uri.fsPath);
    const projectFiles = await collectWorkspaceFiles(workspaceFolder, (name) =>
      /\.kicad_pro$/i.test(name)
    );
    for (const projectFile of projectFiles) {
      projects.push(createProjectContext(workspaceFolder, projectFile));
    }
  }

  return projects.sort((left, right) =>
    pathComparisonKey(left.projectFile).localeCompare(
      pathComparisonKey(right.projectFile)
    )
  );
}

export function pickActiveProject(
  projects: readonly ProjectContext[],
  options: ActiveProjectPickOptions = {}
): ProjectContext | undefined {
  if (!projects.length) {
    return undefined;
  }

  // Explicit selections (including the persisted user preference) win.
  for (const id of [
    options.requestedProjectId,
    options.persistedActiveProjectId
  ]) {
    const match = id
      ? projects.find((project) => project.id === id)
      : undefined;
    if (match) return cloneProjectContext(match);
  }

  // An automatically selected previous project is not an explicit preference.
  // In multi-project workspaces the visible file determines the active
  // project, otherwise ERC can publish findings to one project while the
  // Validation panel is pinned to another (showing "Not run").
  const resourceProject = findProjectForResource(
    projects,
    options.activeResourcePath
  );
  if (resourceProject) return resourceProject;

  const previousProject = options.previousActiveProjectId
    ? projects.find((project) => project.id === options.previousActiveProjectId)
    : undefined;
  if (previousProject) return cloneProjectContext(previousProject);

  return cloneProjectContext(projects[0]!);
}

export function findProjectForResource(
  projects: readonly ProjectContext[],
  resource: vscode.Uri | string | undefined
): ProjectContext | undefined {
  const resourcePath =
    typeof resource === 'string' ? resource : resource?.fsPath;
  if (!resourcePath) {
    return undefined;
  }
  const resolvedResource = path.resolve(resourcePath);
  const resourceStem = path
    .basename(resolvedResource, path.extname(resolvedResource))
    .toLowerCase();
  const candidates = projects
    .filter(
      (project) =>
        samePath(project.projectFile, resolvedResource) ||
        isWithinDirectory(project.rootPath, resolvedResource)
    )
    .sort((left, right) => {
      const depthDiff = right.rootPath.length - left.rootPath.length;
      if (depthDiff !== 0) return depthDiff;
      const leftMatch = left.name.toLowerCase() === resourceStem ? 1 : 0;
      const rightMatch = right.name.toLowerCase() === resourceStem ? 1 : 0;
      return rightMatch - leftMatch;
    });

  return candidates[0] ? cloneProjectContext(candidates[0]) : undefined;
}

export function cloneProjectContext(project: ProjectContext): ProjectContext {
  return { ...project };
}

export function mcpProjectArguments(
  project: ProjectContext | undefined
): Record<string, unknown> {
  if (!project) {
    return {};
  }

  const context = cloneProjectContext(project);
  return {
    project: context,
    projectId: context.id,
    projectName: context.name,
    projectRoot: context.rootPath,
    projectFile: context.projectFile
  };
}

export function createProjectContext(
  workspaceFolder: string,
  projectFile: string
): ProjectContext {
  const resolvedProjectFile = path.resolve(projectFile);
  const rootPath = path.dirname(resolvedProjectFile);
  return {
    id: vscode.Uri.file(resolvedProjectFile).toString(),
    name: path.basename(resolvedProjectFile, '.kicad_pro'),
    rootPath,
    projectFile: resolvedProjectFile,
    workspaceFolder
  };
}

function isWithinDirectory(rootPath: string, filePath: string): boolean {
  const relative = path.relative(rootPath, filePath);
  return (
    Boolean(relative) &&
    !relative.startsWith('..') &&
    !path.isAbsolute(relative)
  );
}

function samePath(left: string, right: string): boolean {
  return pathComparisonKey(left) === pathComparisonKey(right);
}

function pathComparisonKey(filePath: string): string {
  const normalizedPath = path.normalize(filePath);
  return CASE_INSENSITIVE_PLATFORM_PATHS
    ? normalizedPath.toLowerCase()
    : normalizedPath;
}

const CASE_INSENSITIVE_PLATFORM_PATHS =
  process.platform === 'win32' || process.platform === 'darwin';
