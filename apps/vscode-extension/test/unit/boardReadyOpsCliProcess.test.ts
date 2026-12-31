// Spawns real processes on purpose: mocking child_process is what allowed an
// unspawnable `npx.cmd` invocation to ship for Windows.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runBoardReadyOpsCommand } from '../../src/boardreadyops/cli';
import { workspace } from './vscodeMock';

const FAKE_CLI = `
const [mode, ...rest] = process.argv.slice(2);
if (mode === 'wait') {
  require('node:fs').writeFileSync(rest[0], String(process.pid));
  setInterval(() => {}, 1000);
} else {
  process.stdout.write(JSON.stringify([mode, ...rest]));
  process.exitCode = 3;
}
`;

function createProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bro cli '));
  const packageDir = path.join(root, 'node_modules', 'boardreadyops');
  const binDir = path.join(root, 'node_modules', '.bin');
  fs.mkdirSync(packageDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"private":true}');
  fs.writeFileSync(
    path.join(packageDir, 'package.json'),
    '{"name":"boardreadyops","version":"0.0.0","bin":"cli.js"}'
  );
  fs.writeFileSync(path.join(packageDir, 'cli.js'), FAKE_CLI);
  fs.writeFileSync(
    path.join(binDir, 'boardreadyops'),
    '#!/bin/sh\nexec node "$(dirname "$0")/../boardreadyops/cli.js" "$@"\n',
    { mode: 0o755 }
  );
  // Same shape as npm's cmd shim: a bare `%~dp0` is wrong when the batch file
  // is found through PATH.
  fs.writeFileSync(
    path.join(binDir, 'boardreadyops.cmd'),
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'node "%dp0%\\..\\boardreadyops\\cli.js" %*',
      ''
    ].join('\r\n')
  );
  return root;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('runBoardReadyOpsCommand with real processes', () => {
  let project: string;

  beforeAll(() => {
    workspace.isTrusted = true;
    project = createProject();
  });

  afterAll(() => {
    fs.rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  });

  it('runs the project-local CLI and passes arguments through unchanged', async () => {
    const args = [
      'echo',
      'two words',
      'a&b',
      'x|y',
      '(paren)',
      '100%',
      '%PATH%',
      'caret^'
    ];

    const result = await runBoardReadyOpsCommand(project, args);

    expect(result.exitCode).toBe(3);
    expect(JSON.parse(result.stdout)).toEqual(args);
  }, 60_000);

  // POSIX shells and npm forward signals themselves; Windows does not.
  const windowsOnly = process.platform === 'win32' ? it : it.skip;

  windowsOnly(
    'stops the whole process tree when cancelled',
    async () => {
      const pidFile = path.join(project, 'cli.pid');
      let cancel: () => void = () => undefined;
      const token = {
        isCancellationRequested: false,
        onCancellationRequested: (handler: () => void) => {
          cancel = handler;
          return { dispose: () => undefined };
        }
      };
      const result = runBoardReadyOpsCommand(
        project,
        ['wait', pidFile],
        token as never
      );
      const outcome = expect(result).rejects.toThrow('cancelled');

      await waitFor(() => fs.existsSync(pidFile));
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      cancel();

      await outcome;
      await waitFor(() => !isRunning(pid));
    },
    90_000
  );
});
