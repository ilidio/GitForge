// The shell lives in its own window. The main renderer can only ask for that
// window to be opened: it never sends input and never sees output, so a
// compromised main renderer does not get a shell.
const fs = require('fs');
const path = require('path');
const { runGit } = require('./git');
const { createTerminals } = require('./terminal');

const PAGE = path.join(__dirname, 'terminal-window', 'index.html');

async function repositoryDirectory(repoPath) {
  if (typeof repoPath !== 'string' || !path.isAbsolute(repoPath)) {
    throw new Error('The terminal needs an absolute repository path');
  }
  const directory = fs.realpathSync(repoPath);
  await runGit(['rev-parse', '--show-toplevel'], directory); // throws outside a repository
  return directory;
}

function createTerminalWindows({ BrowserWindow, ipcMain, shell, restrictNavigation }, terminals = createTerminals()) {
  const windows = new Map(); // repository directory -> window
  const owners = new Map(); // webContents of a terminal window -> repository directory

  async function open(repoPath) {
    const directory = await repositoryDirectory(repoPath);
    const existing = windows.get(directory);
    if (existing) {
      existing.focus();
      return;
    }
    const window = new BrowserWindow({
      width: 800,
      height: 450,
      title: `Terminal - ${path.basename(directory)}`,
      backgroundColor: '#020617',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        preload: path.join(__dirname, 'terminal-window', 'preload.js'),
      },
    });
    const contents = window.webContents;
    windows.set(directory, window);
    owners.set(contents, directory);
    restrictNavigation(contents, 'file://', shell);
    // restrictNavigation allows any file: URL for this origin; this page never navigates.
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('destroyed', () => {
      terminals.kill(contents);
      owners.delete(contents);
    });
    window.on('closed', () => {
      if (windows.get(directory) === window) windows.delete(directory);
    });
    await window.loadFile(PAGE);
  }

  // Only the top frame of a terminal window may drive a shell
  const from = (channel, handler) => ipcMain.on(channel, (event, payload) => {
    const directory = owners.get(event.sender);
    if (directory === undefined || event.senderFrame !== event.sender.mainFrame) return;
    handler(event.sender, payload, directory);
  });
  from('terminal:start', (contents, dimensions, directory) => terminals.spawn(contents, directory, dimensions));
  from('terminal:input', (contents, data) => terminals.input(contents, data));
  from('terminal:resize', (contents, dimensions) => terminals.resize(contents, dimensions));

  return {
    open,
    closeAll: () => [...windows.values()].forEach(window => window.destroy()),
    killAll: terminals.killAll,
  };
}

module.exports = { createTerminalWindows };
