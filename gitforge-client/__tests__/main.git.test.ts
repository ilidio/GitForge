// @vitest-environment node
// Runs the real IPC handlers from main.js against a temporary repository, with
// Electron (and the sidecar process) faked.
import { execFileSync } from 'child_process';
import fs from 'fs';
import Module, { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type Handler = (event: unknown, args?: unknown) => Promise<unknown>;

const handlers = new Map<string, Handler>();
const sidecarSpawns: { env?: Record<string, string> }[] = [];
let root: string;
let repo: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const invoke = (channel: string, args?: unknown) => handlers.get(channel)!({}, args);
const pwned = () => fs.existsSync(path.join(repo, 'pwned'));

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitforge-main-'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git('add', 'a.txt');
    git('commit', '-qm', 'init');

    const electron = {
        app: {
            setName() {}, on() {}, quit() {}, isPackaged: false, dock: { setIcon() {} },
            getPath: () => root, whenReady: () => Promise.resolve(),
        },
        BrowserWindow: class {
            webContents = { openDevTools() {}, send() {} };
            loadURL = async () => {};
        },
        ipcMain: { handle: (name: string, fn: Handler) => handlers.set(name, fn), on() {} },
        Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
        dialog: {}, shell: {},
    };
    const loader = Module as unknown as { _load: (...args: unknown[]) => unknown };
    const load = loader._load;
    vi.spyOn(loader, '_load').mockImplementation(function (this: unknown, ...args: unknown[]) {
        if (args[0] === 'electron') return electron;
        const loaded = load.apply(this, args);
        if (args[0] !== 'child_process') return loaded;
        return {
            ...(loaded as object),
            spawn: (_cmd: string, _args: string[], options: { env?: Record<string, string> }) => {
                sidecarSpawns.push(options);
                return { on() {}, kill() {} };
            },
        };
    });
    createRequire(import.meta.url)('../main.js');
    await vi.waitFor(() => expect(handlers.has('git:status')).toBe(true));
    await vi.waitFor(() => expect(sidecarSpawns).toHaveLength(1));
});

afterAll(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

describe('main.js git handlers', () => {
    it('gives the sidecar the same token the renderer receives', async () => {
        const token = await invoke('sidecar:getToken');
        expect(token).toMatch(/^[0-9a-f]{64}$/);
        expect(sidecarSpawns[0].env?.GITFORGE_TOKEN).toBe(token);
    });

    it('treats shell syntax in names and messages as plain text', async () => {
        const name = 'a$(touch pwned)`touch pwned`.txt';
        fs.writeFileSync(path.join(repo, name), 'x\n');

        await invoke('git:stage', { repoPath: repo, filePath: name });
        await invoke('git:diffDetails', { repoPath: repo, filePath: name, staged: true });
        await invoke('git:stashPush', { repoPath: repo, message: '$(touch pwned)', files: [name] });
        await invoke('git:createTag', { repoPath: repo, name: 'v1', message: 'fix `touch pwned`' });
        await invoke('git:grep', { repoPath: repo, pattern: '$(touch pwned)' });

        expect(pwned()).toBe(false);
        expect(git('stash', 'list')).toContain('$(touch pwned)');
        expect(git('tag', '-l', '--format=%(subject)', 'v1').trim()).toBe('fix `touch pwned`');
        git('stash', 'drop');
    });

    it('refuses values that git would read as options or that run commands', async () => {
        const rejected: [string, object][] = [
            ['git:checkout', { repoPath: repo, target: '--orphan=x' }],
            ['git:archive', { repoPath: repo, ref: '--remote=x', outputPath: path.join(root, 'o.zip') }],
            ['git:clone', { url: 'ext::sh -c "touch pwned"', destination: path.join(root, 'c') }],
            ['git:addRemote', { repoPath: repo, name: 'x', url: '--mirror=fetch' }],
            ['git:reset', { repoPath: repo, target: 'HEAD', mode: 'merge' }],
            ['git:getCustomGraph', { repoPath: repo, command: 'touch pwned' }],
            ['git:getCustomGraph', { repoPath: repo, command: 'git log --output=pwned' }],
        ];
        for (const [channel, args] of rejected) {
            await expect(invoke(channel, args), channel).rejects.toThrow();
        }
        expect(pwned()).toBe(false);
    });

    it('still runs the built-in graph views', async () => {
        for (const command of [
            'git log --graph --all --oneline --decorate --pretty=format:"%C(auto)%h %d %s" -n 50',
            'git log --oneline --graph -n 50',
            'git log --all --branches --tags --decorate --graph --pretty=format:"%H|%an|%ad|%s" -n 50',
            'git log --all --graph --decorate -n 50',
        ]) {
            await expect(invoke('git:getCustomGraph', { repoPath: repo, command })).resolves.toContain('*');
        }
    });

    it('keeps reset, checkout, config and repo stats working', async () => {
        await invoke('git:reset', { repoPath: repo, target: 'HEAD', mode: 'keep' });
        await invoke('git:reset', { repoPath: repo, target: 'HEAD', mode: 'soft' });
        await invoke('git:checkout', { repoPath: repo, target: 'HEAD' });
        await invoke('git:setConfig', { repoPath: repo, key: 'user.name', value: '-dash name' });
        expect(git('config', 'user.name').trim()).toBe('-dash name');
        await expect(invoke('git:getRepoStats', repo)).resolves.toMatchObject({ hotFiles: '1 a.txt' });
    });
});
