import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  collectWorkspaceFiles,
  findFirstDiscoveredFile
} from '../../src/workspace/projectDiscovery';
import { discoverKiCadProjects } from '../../src/workspace/projectContext';
import { KiCadProjectTreeProvider } from '../../src/providers/projectTreeProvider';
import {
  resolveTargetFile,
  workspaceHasVariants
} from '../../src/utils/workspaceUtils';
import { __setConfiguration, workspace, Uri, window } from './vscodeMock';

jest.mock('vscode', () => jest.requireActual('./vscodeMock'), {
  virtual: true
});

describe('#1064 workspace project discovery exclusions', () => {
  let root: string;
  const originalFolders = workspace.workspaceFolders;

  function write(relative: string, content = ''): string {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    return file;
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'kicad-discovery-'));
    workspace.workspaceFolders = [{ uri: Uri.file(root) }] as never;
    __setConfiguration({});
    window.activeTextEditor = undefined;
  });

  afterEach(() => {
    workspace.workspaceFolders = originalFolders;
    __setConfiguration({});
    window.activeTextEditor = undefined;
    fs.rmSync(root, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('applies the same hidden and excluded paths to project state, tree and automatic target selection', async () => {
    const board = write('hardware/main.kicad_pcb');
    write('hardware/main.kicad_pro', '{}');
    write('hardware/main.kicad_sch');
    for (const dir of [
      '.temp',
      'cache',
      'scratch',
      'ignored',
      'fab',
      'board-backups'
    ]) {
      write(dir + '/noise.kicad_pro', '{}');
      write(dir + '/noise.kicad_pcb');
      write(dir + '/noise.kicad_sch');
    }
    write('.gitignore', 'ignored/\nfab/\n');
    write('fab/report.pdf');
    __setConfiguration({
      'files.exclude': { '**/cache/**': true },
      'search.exclude': { '**/scratch': true }
    });

    const projects = await discoverKiCadProjects(
      vscode.workspace.workspaceFolders
    );
    expect(projects.map((p) => p.name)).toEqual(['main']);
    const [tree] = await new KiCadProjectTreeProvider().getChildren();
    expect(
      tree?.children
        ?.find((node) => node.label === 'Project Files')
        ?.children?.map((node) => node.label)
    ).toEqual(['main.kicad_pro']);
    expect(
      tree?.children
        ?.find((node) => node.label === 'PCB')
        ?.children?.map((node) => node.label)
    ).toEqual(['main.kicad_pcb']);
    expect(
      tree?.children
        ?.find((node) => node.label === 'Fabrication Outputs')
        ?.children?.map((node) => node.label)
    ).toEqual(['report.pdf']);
    await expect(resolveTargetFile(undefined, '.kicad_pcb')).resolves.toBe(
      board
    );
    // An explicit command target remains accessible even if not indexed.
    const excluded = Uri.file(path.join(root, '.temp/noise.kicad_pcb'));
    await expect(
      resolveTargetFile(excluded as never, '.kicad_pcb')
    ).resolves.toBe(excluded.fsPath);
  });

  it('handles nested gitignore negations, anchored patterns, directory rules and disabled ignore settings', async () => {
    write(
      '.gitignore',
      '/root-only.kicad_pro\n*.kicad_pro\n!keep.kicad_pro\nignored/\n'
    );
    write('keep.kicad_pro');
    write('root-only.kicad_pro');
    write('ignored/keep.kicad_pro');
    write('nested/.gitignore', '!*.kicad_pro\n/local-only.kicad_pro\n');
    write('nested/root-only.kicad_pro');
    write('nested/local-only.kicad_pro');
    write('nested/deeper/local-only.kicad_pro');
    write('nested/deeper/other.kicad_pro');
    const scan = () =>
      collectWorkspaceFiles(root, (n) => n.endsWith('.kicad_pro'));
    const relative = (files: string[]) =>
      files.map((f) => path.relative(root, f).split(path.sep).join('/'));
    expect(relative(await scan())).toEqual([
      'keep.kicad_pro',
      'nested/deeper/local-only.kicad_pro',
      'nested/deeper/other.kicad_pro',
      'nested/root-only.kicad_pro'
    ]);
    __setConfiguration({ 'search.useIgnoreFiles': false });
    expect(await scan()).toHaveLength(7);
  });

  it('uses per-root settings and honors conditional and disabled exclusion values', async () => {
    const left = path.join(root, 'left');
    const right = path.join(root, 'right');
    for (const dir of ['left', 'right']) {
      write(dir + '/scratch/board.kicad_pro');
      write(dir + '/pair.kicad_sch');
      write(dir + '/pair.kicad_pcb');
      write(dir + '/solo.kicad_sch');
      write(dir + '/visible/board.kicad_pro');
    }
    workspace.workspaceFolders = [
      { uri: Uri.file(left) },
      { uri: Uri.file(right) }
    ] as never;
    jest.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(
      (_section, scope) =>
        ({
          get: (key: string, fallback: unknown) =>
            key === 'files.exclude'
              ? {
                  '**/scratch/**': (scope as vscode.Uri).fsPath === left,
                  '**/*.kicad_sch': { when: '$(basename).kicad_pcb' },
                  '**/visible': false
                }
              : fallback
        }) as vscode.WorkspaceConfiguration
    );
    const projects = await discoverKiCadProjects(
      vscode.workspace.workspaceFolders
    );
    expect(
      projects.map((p) =>
        path.relative(root, p.projectFile).split(path.sep).join('/')
      )
    ).toEqual([
      'left/visible/board.kicad_pro',
      'right/scratch/board.kicad_pro',
      'right/visible/board.kicad_pro'
    ]);
    const files = await collectWorkspaceFiles(left, (n) =>
      n.endsWith('.kicad_sch')
    );
    expect(files).toEqual([path.join(left, 'solo.kicad_sch')]);
  });

  it('inherits workspace ignore rules in project-scoped fallback and avoids nested projects', async () => {
    write('.gitignore', 'hardware/a-ignored/\n');
    write('hardware/main.kicad_pro');
    write('hardware/a-ignored/bad.kicad_pcb');
    write('hardware/b-nested/child.kicad_pro');
    write('hardware/b-nested/child.kicad_pcb');
    write('hardware/.temp/bad.kicad_pcb');
    const valid = write('hardware/main.kicad_pcb');
    await expect(
      resolveTargetFile(undefined, '.kicad_pcb', {
        projectRoot: path.join(root, 'hardware')
      })
    ).resolves.toBe(valid);
  });

  it('does not fall back to a different project when the selected project has no visible target', async () => {
    write('hardware/main.kicad_pro');
    write('hardware/.temp/excluded.kicad_pcb');
    const other = write('another/other.kicad_pcb');
    window.activeTextEditor = { document: { uri: Uri.file(other) } } as never;
    await expect(
      resolveTargetFile(undefined, '.kicad_pcb', {
        projectRoot: path.join(root, 'hardware')
      })
    ).resolves.toBeUndefined();
  });

  it('discovers explicitly opened hidden roots without scanning hidden descendants', async () => {
    const hidden = path.join(root, '.selected');
    write('.selected/main.kicad_pro');
    write('.selected/.temp/noise.kicad_pro');
    workspace.workspaceFolders = [{ uri: Uri.file(hidden) }] as never;
    expect(
      (await discoverKiCadProjects(vscode.workspace.workspaceFolders)).map(
        (p) => p.name
      )
    ).toEqual(['main']);
  });

  it('skips unreadable directories and ignores unreadable local ignore files', async () => {
    write('blocked/noise.kicad_pcb');
    const board = write('visible/board.kicad_pcb');
    write('visible/.gitignore', '*.kicad_pcb');
    const readDir = fs.promises.readdir.bind(fs.promises);
    const readFile = fs.promises.readFile.bind(fs.promises);
    jest.spyOn(fs.promises, 'readdir').mockImplementation((async (
      ...args: Parameters<typeof fs.promises.readdir>
    ) => {
      if (String(args[0]) === path.join(root, 'blocked'))
        throw new Error('EACCES');
      return readDir(...args);
    }) as typeof fs.promises.readdir);
    jest.spyOn(fs.promises, 'readFile').mockImplementation((async (
      ...args: Parameters<typeof fs.promises.readFile>
    ) => {
      if (String(args[0]) === path.join(root, 'visible', '.gitignore'))
        throw new Error('EACCES');
      return readFile(...args);
    }) as typeof fs.promises.readFile);
    expect(
      await collectWorkspaceFiles(root, (n) => n.endsWith('.kicad_pcb'))
    ).toEqual([board]);
  });

  it('falls through empty workspace roots and applies explicit discovery exclusions', async () => {
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    const board = write('second/b.kicad_pcb');
    write('second/a.kicad_pcb');
    workspace.workspaceFolders = [
      { uri: Uri.file(empty) },
      { uri: Uri.file(path.join(root, 'second')) }
    ] as never;
    await expect(
      findFirstDiscoveredFile('**/*.kicad_pcb', '**/a.kicad_pcb')
    ).resolves.toBe(board);
    await expect(
      findFirstDiscoveredFile('**/*.kicad_sch')
    ).resolves.toBeUndefined();
  });

  it('reads variant definitions asynchronously and handles absent or malformed projects', async () => {
    await expect(workspaceHasVariants(undefined)).resolves.toBe(false);
    await expect(
      workspaceHasVariants(write('bad.kicad_pro', 'invalid'))
    ).resolves.toBe(false);
    await expect(
      workspaceHasVariants(write('empty.kicad_pro', '{}'))
    ).resolves.toBe(false);
    await expect(
      workspaceHasVariants(write('variant.kicad_pro', '{"variants":[{}]}'))
    ).resolves.toBe(true);
    await expect(
      workspaceHasVariants(
        write('legacy.kicad_pro', '{"design_variants":[{}]}')
      )
    ).resolves.toBe(true);
  });

  it('does not follow directory junctions into another workspace path', async () => {
    const target = path.join(root, 'target');
    write('target/board.kicad_pro');
    fs.symlinkSync(
      target,
      path.join(root, 'alias'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    const files = await collectWorkspaceFiles(root, (n) =>
      n.endsWith('.kicad_pro')
    );
    expect(files).toEqual([path.join(target, 'board.kicad_pro')]);
  });
});
