// @vitest-environment node
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { describe, expect, it, vi } from 'vitest';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

type Bridge = {
    invoke: (channel: string) => unknown;
    send: (channel: string) => void;
    on: (channel: string, listener: (...args: unknown[]) => void) => void;
};

function loadPreload() {
    const exposed: Record<string, unknown> = {};
    const ipcRenderer = { invoke: vi.fn(), send: vi.fn(), on: vi.fn(), removeAllListeners: vi.fn() };
    const contextBridge = { exposeInMainWorld: (name: string, value: unknown) => { exposed[name] = value; } };
    vm.runInNewContext(read('preload.js'), { require: () => ({ contextBridge, ipcRenderer }) });
    return { exposed, ipcRenderer, bridge: exposed.gitforge as Bridge };
}

describe('preload bridge', () => {
    it('allows every channel main.js serves and nothing else', () => {
        const { bridge, ipcRenderer } = loadPreload();
        const main = read('main.js');
        // terminal-window.js channels belong to the terminal window's own preload
        const channels = (method: string) =>
            [...main.matchAll(new RegExp(`ipcMain\\.${method}\\('([^']+)'`, 'g'))].map(match => match[1]);

        expect(channels('handle').length).toBeGreaterThan(50);
        for (const channel of channels('handle')) bridge.invoke(channel);
        for (const channel of channels('on')) bridge.send(channel);

        expect(() => bridge.invoke('shell:exec')).toThrow();
        expect(() => bridge.send('git:reset')).toThrow();
        expect(() => bridge.send('terminal:input')).toThrow();
        expect(() => bridge.send('terminal:start')).toThrow();
        expect(() => bridge.on('other', () => {})).toThrow();
        expect(ipcRenderer.invoke).toHaveBeenCalledTimes(channels('handle').length);
    });

    it('hides the IPC event and exposes only the bridge', () => {
        const { bridge, ipcRenderer, exposed } = loadPreload();
        const listener = vi.fn();
        bridge.on('menu:open-repo', listener);
        ipcRenderer.on.mock.calls[0][1]({ sender: 'secret' }, '/repo');

        expect(listener).toHaveBeenCalledWith(null, '/repo');
        expect(Object.keys(exposed)).toEqual(['gitforge']);
    });
});
