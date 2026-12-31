import * as fs from 'node:fs';
import * as path from 'node:path';

export interface NpxInvocation {
  command: string;
  args: string[];
}

/**
 * Resolves how to start npx without a shell.
 *
 * Node refuses to spawn `npx.cmd` without one, so on Windows npm's JavaScript
 * entry point is run with `node` instead. Only absolute PATH entries are used:
 * a bare command name would also be looked up in the project directory there.
 */
export function resolveNpxInvocation(
  npxArgs: string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (file: string) => boolean = fs.existsSync
): NpxInvocation {
  if (platform !== 'win32') {
    return { command: 'npx', args: npxArgs };
  }

  const directories = (env['PATH'] ?? env['Path'] ?? '')
    .split(';')
    .map((entry) => entry.replaceAll('"', ''))
    .filter((entry) => path.win32.isAbsolute(entry));
  const findOnPath = (name: string): string | undefined =>
    directories
      .map((directory) => path.win32.join(directory, name))
      .find((file) => fileExists(file));

  for (const directory of directories) {
    const executable = path.win32.join(directory, 'npx.exe');
    if (fileExists(executable)) {
      return { command: executable, args: npxArgs };
    }
    if (!fileExists(path.win32.join(directory, 'npx.cmd'))) {
      continue;
    }
    const script = path.win32.join(
      directory,
      'node_modules',
      'npm',
      'bin',
      'npx-cli.js'
    );
    const bundledNode = path.win32.join(directory, 'node.exe');
    const node = fileExists(bundledNode) ? bundledNode : findOnPath('node.exe');
    if (node && fileExists(script)) {
      return { command: node, args: [script, ...npxArgs] };
    }
  }

  throw new Error(
    'BoardReadyOps needs Node.js with npm on PATH. Install Node.js 24 and restart VS Code.'
  );
}
