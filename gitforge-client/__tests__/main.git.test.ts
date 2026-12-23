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
            setName() {}, on() {}, quit() {}, isPackaged: false, requestSingleInstanceLock: () => true, dock: { setIcon() {} },
            getPath: () => root, whenReady: () => Promise.resolve(),
        },
        BrowserWindow: class {
            webContents = { openDevTools() {}, send() {}, on() {}, setWindowOpenHandler() {} };
            on() {}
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
    it('only writes the config keys the UI edits', async () => {
        await invoke('git:setConfig', { repoPath: repo, key: 'user.name', value: 'Allowed' });
        expect(git('config', 'user.name').trim()).toBe('Allowed');
        await expect(invoke('git:setConfig', { repoPath: repo, key: 'core.fsmonitor', value: 'touch pwned' }))
            .rejects.toThrow('not allowed');
    });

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

describe('discard, unstage and file writes', () => {
    const write = (name: string, content: string) => fs.writeFileSync(path.join(repo, name), content);
    const exists = (name: string) => fs.existsSync(path.join(repo, name));
    const status = () => git('status', '--porcelain', '--untracked-files=all', '--', '.', ':!a$*').trim();
    const reset = () => {
        git('reset', '-q', '--hard');
        git('clean', '-qfd');
    };

    it('removes a staged new file and an untracked directory', async () => {
        reset();
        write('new.txt', 'x\n');
        git('add', 'new.txt');
        fs.mkdirSync(path.join(repo, 'dir'));
        write('dir/u.txt', 'x\n');

        await invoke('git:discardPath', { repoPath: repo, filePath: 'new.txt' });
        await invoke('git:discardUnstaged', { repoPath: repo, filePath: 'dir/' });

        expect([exists('new.txt'), exists('dir'), status()]).toEqual([false, false, '']);
    });

    it('undoes a staged rename, through unstage or discard', async () => {
        reset();
        git('mv', 'a.txt', 'é renamed.txt');
        await invoke('git:unstage', { repoPath: repo, filePath: 'é renamed.txt' });
        expect(git('diff', '--cached', '--name-only').trim()).toBe('');

        git('add', '-A');
        await invoke('git:discardPath', { repoPath: repo, filePath: 'é renamed.txt' });
        expect([exists('a.txt'), exists('é renamed.txt'), status()]).toEqual([true, false, '']);
    });

    it('reports failures and refuses to discard everything', async () => {
        await expect(invoke('git:discardPath', { repoPath: repo, filePath: '.' })).rejects.toThrow();
        await expect(invoke('git:discardPath', { repoPath: root, filePath: 'a.txt' })).rejects.toThrow();
    });

    it('only writes .gitignore and conflicted files', async () => {
        reset();
        const at = (name: string) => path.join(repo, name);
        await invoke('fs:appendFile', { path: at('.gitignore'), content: 'x\n' });
        expect(fs.readFileSync(at('.gitignore'), 'utf8')).toBe('x\n');

        for (const [channel, file] of [
            ['fs:appendFile', at('.git/config')],
            ['fs:appendFile', at('a.txt')],
            ['fs:appendFile', path.join(root, '.gitignore')],
            ['fs:writeFile', at('a.txt')],
            ['fs:writeFile', at('.git/hooks/pre-commit')],
            ['fs:writeFile', path.join(root, 'outside.txt')],
        ]) {
            await expect(invoke(channel, { path: file, content: 'bad' }), file).rejects.toThrow();
        }

        reset();
        git('checkout', '-qb', 'other');
        write('a.txt', 'other\n');
        git('commit', '-qam', 'other');
        git('checkout', '-q', '-');
        write('a.txt', 'main\n');
        git('commit', '-qam', 'main');
        expect(() => git('merge', 'other')).toThrow();
        await invoke('fs:writeFile', { path: at('a.txt'), content: 'resolved\n' });
        expect(fs.readFileSync(at('a.txt'), 'utf8')).toBe('resolved\n');
    });
});
