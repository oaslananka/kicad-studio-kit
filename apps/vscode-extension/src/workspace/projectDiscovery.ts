import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import ignore from 'ignore';
import { Minimatch } from 'minimatch';

const CASE_INSENSITIVE =
  process.platform === 'win32' || process.platform === 'darwin';
const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
  'generated',
  'temp',
  'tmp',
  'backups',
  'backup'
]);

export const DISCOVERY_CONFIGURATION_KEYS = [
  'files.exclude',
  'search.exclude',
  'search.useIgnoreFiles',
  'kicadstudio.defaultOutputDir'
] as const;

type ExcludeSetting = boolean | { when?: string };
interface ExcludeRule {
  glob: Minimatch;
  when: string | undefined;
}
interface IgnoreLayer {
  root: string;
  rules: ReturnType<typeof ignore>;
}
interface ScanOptions {
  projectRoot?: string;
  fabrication?: boolean;
}

function relativePath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

function within(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

function ignoredDirectory(name: string): boolean {
  const normalized = name.toLowerCase();
  return (
    normalized.startsWith('.') ||
    IGNORED_DIRECTORIES.has(normalized) ||
    normalized.endsWith('-backups')
  );
}

function ignoredFile(name: string): boolean {
  return /(?:\.bak|\.backup|\.lck|\.lock|\.tmp|~)$/i.test(name);
}

function compileExcludes(root: string): ExcludeRule[] {
  const config = vscode.workspace.getConfiguration(
    undefined,
    vscode.Uri.file(root)
  );
  const result: ExcludeRule[] = [];
  for (const key of ['files.exclude', 'search.exclude']) {
    for (const [pattern, value] of Object.entries(
      config.get<Record<string, ExcludeSetting>>(key, {}) ?? {}
    )) {
      if (
        value !== true &&
        !(value && typeof value === 'object' && typeof value.when === 'string')
      )
        continue;
      try {
        result.push({
          glob: new Minimatch(pattern, {
            dot: true,
            nocase: CASE_INSENSITIVE,
            nonegate: true,
            nocomment: true
          }),
          when: typeof value === 'object' ? value.when : undefined
        });
      } catch {
        // Invalid user glob: do not hide unrelated files.
      }
    }
  }
  return result;
}

function settingExcluded(
  rules: readonly ExcludeRule[],
  relative: string,
  entry: fs.Dirent,
  siblings: ReadonlySet<string>
): boolean {
  return rules.some(({ glob, when }) => {
    if (
      !glob.match(relative) &&
      !(entry.isDirectory() && glob.match(relative + '/'))
    )
      return false;
    if (when === undefined) return true;
    const sibling = when.replaceAll('$(basename)', path.parse(entry.name).name);
    return (
      !entry.isDirectory() &&
      siblings.has(CASE_INSENSITIVE ? sibling.toLowerCase() : sibling)
    );
  });
}

function gitIgnored(
  layers: readonly IgnoreLayer[],
  file: string,
  directory: boolean
): boolean {
  let excluded = false;
  for (const layer of layers) {
    const relative = relativePath(layer.root, file);
    const result = layer.rules.test(relative + (directory ? '/' : ''));
    if (result.ignored) excluded = true;
    else if (result.unignored) excluded = false;
  }
  return excluded;
}

async function withLocalIgnoreFile(
  current: string,
  entries: readonly fs.Dirent[],
  layers: readonly IgnoreLayer[]
): Promise<readonly IgnoreLayer[]> {
  if (!entries.some((entry) => entry.name === '.gitignore' && entry.isFile()))
    return layers;
  try {
    const content = await fs.promises.readFile(
      path.join(current, '.gitignore'),
      'utf8'
    );
    return [
      ...layers,
      {
        root: current,
        rules: ignore({ ignorecase: CASE_INSENSITIVE }).add(content)
      }
    ];
  } catch {
    return layers;
  }
}

/**
 * Local, read-only discovery. The explicitly opened root is always visited;
 * hidden descendants, ignored files and symlink entries are not indexed.
 * Fabrication output is an explicit, separate listing, not a source project.
 */
export async function collectWorkspaceFiles(
  rootPath: string,
  matches: (name: string, relative: string) => boolean,
  options: ScanOptions = {}
): Promise<string[]> {
  const root = path.resolve(rootPath);
  const projectRoot = options.projectRoot && path.resolve(options.projectRoot);
  if (projectRoot && !within(root, projectRoot)) return [];
  const config = vscode.workspace.getConfiguration(
    undefined,
    vscode.Uri.file(root)
  );
  const excludes = options.fabrication ? [] : compileExcludes(root);
  const useIgnore =
    !options.fabrication && config.get('search.useIgnoreFiles', true);
  const output = options.fabrication
    ? root
    : path.resolve(root, config.get('kicadstudio.defaultOutputDir', 'fab'));
  const result: string[] = [];

  const visit = async (
    current: string,
    inherited: readonly IgnoreLayer[]
  ): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    const layers = useIgnore
      ? await withLocalIgnoreFile(current, entries, inherited)
      : inherited;
    const siblings = new Set(
      entries.map((entry) =>
        CASE_INSENSITIVE ? entry.name.toLowerCase() : entry.name
      )
    );
    const visible = entries.filter((entry) => {
      if (!entry.isFile() && !entry.isDirectory()) return false;
      const absolute = path.join(current, entry.name);
      const directory = entry.isDirectory();
      if (
        directory
          ? ignoredDirectory(entry.name) ||
            (path.relative(root, output) !== '' &&
              path.relative(output, absolute) === '')
          : ignoredFile(entry.name)
      )
        return false;
      return (
        !settingExcluded(
          excludes,
          relativePath(root, absolute),
          entry,
          siblings
        ) && !gitIgnored(layers, absolute, directory)
      );
    });
    const inProject = !projectRoot || within(projectRoot, current);
    // A nested project owns its files; a parent command must not select them.
    if (
      projectRoot &&
      inProject &&
      path.relative(projectRoot, current) !== '' &&
      entries.some(
        (entry) => entry.isFile() && /\.kicad_pro$/i.test(entry.name)
      )
    )
      return;
    for (const entry of visible) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (
          !projectRoot ||
          within(projectRoot, absolute) ||
          within(absolute, projectRoot)
        )
          await visit(absolute, layers);
      } else if (
        inProject &&
        matches(entry.name, relativePath(root, absolute))
      ) {
        result.push(absolute);
      }
    }
  };
  await visit(root, []);
  return result.sort((left, right) => {
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
}

export async function findFirstDiscoveredFile(
  pattern: string,
  exclude?: string
): Promise<string | undefined> {
  const include = new Minimatch(pattern, {
    dot: true,
    nocase: true,
    nonegate: true
  });
  const excluded =
    exclude &&
    new Minimatch(exclude, {
      dot: true,
      nocase: CASE_INSENSITIVE,
      nonegate: true
    });
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const files = await collectWorkspaceFiles(
      folder.uri.fsPath,
      (_name, relative) =>
        include.match(relative) && !(excluded && excluded.match(relative))
    );
    if (files[0]) return files[0];
  }
  return undefined;
}

export function discoveryRootForProject(projectRoot: string): string {
  const containing = (vscode.workspace.workspaceFolders ?? [])
    .map((folder) => path.resolve(folder.uri.fsPath))
    .filter((root) => within(root, projectRoot))
    .sort((a, b) => b.length - a.length);
  return containing[0] ?? projectRoot;
}
