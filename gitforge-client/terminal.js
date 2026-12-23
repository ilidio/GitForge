// One PTY-backed shell per terminal window.
const isWindows = process.platform === 'win32';
// Loaded on first use: if the native module is missing, only the terminal is affected.
const loadPty = () => require('node-pty');

const size = (value, fallback) => (Number.isInteger(value) && value > 0 && value <= 1000 ? value : fallback);

function createTerminals(load = loadPty) {
  const sessions = new Map();

  function send(contents, channel, ...args) {
    if (!contents.isDestroyed?.()) contents.send(channel, ...args);
  }

  function kill(contents) {
    const pty = sessions.get(contents);
    if (!pty) return;
    sessions.delete(contents);
    try {
      // Closing the PTY hangs up the whole foreground job, not just the shell
      pty.kill();
    } catch {
      // already gone
    }
  }

  function spawn(contents, cwd, { cols, rows } = {}) {
    kill(contents);
    let pty;
    try {
      const file = isWindows ? 'powershell.exe' : (process.env.SHELL || '/bin/bash');
      pty = load().spawn(file, [], {
        name: 'xterm-256color',
        cwd,
        cols: size(cols, 80),
        rows: size(rows, 24),
        env: { ...process.env, TERM: 'xterm-256color' },
      });
    } catch (error) {
      send(contents, 'terminal:data', `Could not start the terminal: ${error.message}\r\n`);
      return;
    }
    sessions.set(contents, pty);
    const isCurrent = () => sessions.get(contents) === pty;
    pty.onData((data) => {
      if (isCurrent()) send(contents, 'terminal:data', data);
    });
    pty.onExit(() => {
      if (!isCurrent()) return;
      sessions.delete(contents);
      send(contents, 'terminal:exit');
    });
  }

  function input(contents, data) {
    if (typeof data === 'string') sessions.get(contents)?.write(data);
  }

  function resize(contents, { cols, rows } = {}) {
    try {
      sessions.get(contents)?.resize(size(cols, 80), size(rows, 24));
    } catch {
      // the shell exited in the meantime
    }
  }

  return {
    spawn,
    input,
    resize,
    kill,
    killAll: () => [...sessions.keys()].forEach(kill),
  };
}

module.exports = { createTerminals };
