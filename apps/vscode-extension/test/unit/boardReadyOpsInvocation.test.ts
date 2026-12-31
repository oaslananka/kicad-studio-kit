import { resolveNpxInvocation } from '../../src/boardreadyops/invocation';

const NODE_DIR = 'C:\\Program Files\\nodejs';
const GLOBAL_DIR = 'C:\\Users\\dev\\AppData\\Roaming\\npm';
const CLI = 'node_modules\\npm\\bin\\npx-cli.js';

function resolveOnWindows(pathValue: string, files: string[]) {
  return resolveNpxInvocation(
    ['boardreadyops', 'doctor'],
    'win32',
    { Path: pathValue },
    (file) => files.includes(file)
  );
}

describe('resolveNpxInvocation', () => {
  it('runs npx directly outside Windows', () => {
    expect(resolveNpxInvocation(['boardreadyops'], 'linux', {})).toEqual({
      command: 'npx',
      args: ['boardreadyops']
    });
  });

  it('runs the npm entry point with the node next to npx.cmd', () => {
    expect(
      resolveOnWindows(`"${NODE_DIR}"`, [
        `${NODE_DIR}\\npx.cmd`,
        `${NODE_DIR}\\node.exe`,
        `${NODE_DIR}\\${CLI}`
      ])
    ).toEqual({
      command: `${NODE_DIR}\\node.exe`,
      args: [`${NODE_DIR}\\${CLI}`, 'boardreadyops', 'doctor']
    });
  });

  it('finds node on PATH for a globally upgraded npm', () => {
    expect(
      resolveOnWindows(`${GLOBAL_DIR};${NODE_DIR}`, [
        `${GLOBAL_DIR}\\npx.cmd`,
        `${GLOBAL_DIR}\\${CLI}`,
        `${NODE_DIR}\\node.exe`
      ])
    ).toEqual({
      command: `${NODE_DIR}\\node.exe`,
      args: [`${GLOBAL_DIR}\\${CLI}`, 'boardreadyops', 'doctor']
    });
  });

  it('passes over PATH entries without npx', () => {
    expect(
      resolveNpxInvocation(
        [],
        'win32',
        { PATH: 'C:\\Tools;C:\\Volta' },
        (file) => file === 'C:\\Volta\\npx.exe'
      )
    ).toEqual({ command: 'C:\\Volta\\npx.exe', args: [] });
  });

  it('uses a native npx.exe shim directly', () => {
    expect(resolveOnWindows('C:\\Volta', ['C:\\Volta\\npx.exe'])).toEqual({
      command: 'C:\\Volta\\npx.exe',
      args: ['boardreadyops', 'doctor']
    });
  });

  it('never resolves from a relative PATH entry', () => {
    expect(() =>
      resolveOnWindows('.;tools', ['npx.exe', 'tools\\npx.exe'])
    ).toThrow('Node.js with npm');
  });

  it('skips an incomplete npm installation and reports a missing one', () => {
    expect(() => resolveOnWindows(NODE_DIR, [`${NODE_DIR}\\npx.cmd`])).toThrow(
      'Node.js with npm'
    );
    expect(() => resolveNpxInvocation([], 'win32', {})).toThrow(
      'Node.js with npm'
    );
  });
});
