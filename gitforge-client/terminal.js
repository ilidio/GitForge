// One shell per window. There is no PTY, so the line editing a terminal driver
// would do (echo, Enter, Backspace, Ctrl+C) happens here.
const { spawn } = require('child_process');

const isWindows = process.platform === 'win32';
// bash -i complains about the missing tty on start-up
const NOISE = /^bash: (cannot set terminal process group.*|no job control in this shell)\r?\n/gm;

function createTerminals() {
  const sessions = new Map();

  function send(contents, channel, ...args) {
    if (!contents.isDestroyed?.()) contents.send(channel, ...args);
  }

  function signal(child, name) {
    try {
      // The negative pid reaches the commands started by the shell too
      if (isWindows) child.kill(name);
      else process.kill(-child.pid, name);
    } catch {
      // already gone
    }
  }

  function kill(contents) {
    const session = sessions.get(contents);
    if (!session) return;
    sessions.delete(contents);
    signal(session.child, 'SIGKILL');
  }

  function spawnShell(contents, repoPath) {
    kill(contents);
    const child = spawn(
      isWindows ? 'powershell.exe' : 'bash',
      isWindows ? [] : ['--noprofile', '--norc', '--noediting', '-i'],
      { cwd: repoPath, detached: !isWindows, env: { ...process.env, PS1: '$ ', TERM: 'dumb' } },
    );
    const session = { child, line: '' };
    sessions.set(contents, session);
    const isCurrent = () => sessions.get(contents) === session;
    const forward = (data) => {
      if (isCurrent()) send(contents, 'terminal:data', data.toString().replace(NOISE, ''));
    };
    child.stdout.on('data', forward);
    child.stderr.on('data', forward);
    child.stdin.on('error', () => {});
    child.on('error', (error) => forward(`${error.message}\n`));
    child.on('exit', () => {
      if (!isCurrent()) return;
      sessions.delete(contents);
      send(contents, 'terminal:exit');
    });
  }

  function input(contents, data) {
    const session = sessions.get(contents);
    // Escape sequences (arrows and the like) mean nothing without a PTY
    if (!session || typeof data !== 'string' || data.startsWith('\x1b')) return;
    let echo = '';
    for (const char of data.replace(/\r\n?/g, '\n')) {
      if (char === '\n') {
        echo += '\r\n';
        session.child.stdin.write(`${session.line}\n`);
        session.line = '';
      } else if (char === '\x7f' || char === '\b') {
        if (session.line) {
          session.line = session.line.slice(0, -1);
          echo += '\b \b';
        }
      } else if (char === '\x03') {
        echo += '^C\r\n';
        session.line = '';
        signal(session.child, 'SIGINT');
      } else if (char === '\x04') {
        if (!session.line) session.child.stdin.end();
      } else if (char >= ' ' || char === '\t') {
        session.line += char;
        echo += char;
      }
    }
    if (echo) send(contents, 'terminal:data', echo);
  }

  return {
    spawn: spawnShell,
    input,
    kill,
    killAll: () => [...sessions.keys()].forEach(kill),
  };
}

module.exports = { createTerminals };
