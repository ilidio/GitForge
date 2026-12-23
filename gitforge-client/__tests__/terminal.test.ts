// @vitest-environment node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { afterAll, describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { createTerminals } = load('../terminal.js');
const { createTerminalWindows } = load('../terminal-window.js');
const { outsideGitDir } = load('../safe-fs.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitforge-term-'));
const repo = path.join(root, 'repo');
execFileSync('git', ['init', '-q', repo]);
const terminals = createTerminals();
afterAll(() => {
    terminals.killAll();
    fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('terminal', () => {
    it('is a real TTY that resizes and leaves no old shell behind', async () => {
        let output = '';
        const contents = { send: (channel: string, data?: string) => { if (channel === 'terminal:data') output += data; } };
        const type = (text: string) => terminals.input(contents, text);
        const sees = (pattern: RegExp) => vi.waitFor(() => expect(output).toMatch(pattern), { timeout: 8000 });

        terminals.spawn(contents, repo, { cols: 80, rows: 24 });
        type('tty; echo pid=$$\r');
        await sees(/\/dev\/\w+[\s\S]*pid=\d+/);
        const first = Number(/pid=(\d+)/.exec(output)![1]);
        terminals.resize(contents, { cols: 101, rows: 31 });
        type('stty size\r');
        await sees(/31 101/);

        terminals.spawn(contents, repo);
        await vi.waitFor(() => expect(() => process.kill(first, 0)).toThrow(), { timeout: 4000 });
    }, 20000);
});

describe('terminal window', () => {
    function setup() {
        const listeners = new Map<string, (event: unknown, payload?: unknown) => void>();
        const windows: { webContents: { mainFrame: object } }[] = [];
        class BrowserWindow {
            webContents = { mainFrame: {}, on() {}, setWindowOpenHandler() {} };
            constructor() { windows.push(this); }
            on() {}
            focus() {}
            destroy() {}
            loadFile = async () => {};
        }
        const shells = { spawn: vi.fn(), input: vi.fn(), resize: vi.fn(), kill: vi.fn(), killAll: vi.fn() };
        const ipcMain = { on: (name: string, fn: (event: unknown, payload?: unknown) => void) => listeners.set(name, fn) };
        const api = createTerminalWindows({ BrowserWindow, ipcMain, shell: {}, restrictNavigation() {} }, shells);
        return { api, listeners, windows, shells };
    }

    it('ignores input from any renderer other than its own window', async () => {
        const { api, listeners, windows, shells } = setup();
        await api.open(repo);
        const own = windows[0].webContents;
        const other = { mainFrame: {} };

        listeners.get('terminal:start')!({ sender: other, senderFrame: other.mainFrame });
        listeners.get('terminal:input')!({ sender: other, senderFrame: other.mainFrame }, 'id\r');
        listeners.get('terminal:input')!({ sender: own, senderFrame: {} }, 'id\r');
        expect(shells.spawn).not.toHaveBeenCalled();
        expect(shells.input).not.toHaveBeenCalled();

        listeners.get('terminal:input')!({ sender: own, senderFrame: own.mainFrame }, 'ls\r');
        expect(shells.input).toHaveBeenCalledWith(own, 'ls\r');
    });

    it('only opens in a repository, once per repository', async () => {
        const { api, windows } = setup();
        await expect(api.open('relative')).rejects.toThrow('absolute');
        await expect(api.open(root)).rejects.toThrow();
        await api.open(repo);
        await api.open(repo);
        expect(windows).toHaveLength(1);
    });

    it('refuses destinations inside .git, also through a symlink', () => {
        const link = path.join(root, 'link');
        fs.symlinkSync(path.join(repo, '.git'), link);
        expect(() => outsideGitDir(path.join(repo, '.git', 'hooks'))).toThrow();
        expect(() => outsideGitDir(path.join(link, 'new', 'dir'))).toThrow();
        expect(() => outsideGitDir(path.join(root, 'clone'))).not.toThrow();
    });
});
