import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
    delete (window as unknown as { gitforge?: unknown }).gitforge;
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('sidecar requests', () => {
    it('sends the token from the main process on reads and writes', async () => {
        const invoke = vi.fn().mockResolvedValue('secret-token');
        (window as unknown as { gitforge: unknown }).gitforge = { invoke };
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
        vi.stubGlobal('fetch', fetchMock);
        const api = await import('../api');

        await api.getBranches('/repo');
        await api.commitChanges('/repo', 'msg', 'a', 'a@b.c');

        expect(invoke).toHaveBeenCalledWith('sidecar:getToken');
        expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'X-GitForge-Token': 'secret-token' });
        expect(fetchMock.mock.calls[1][1].headers).toEqual({
            'Content-Type': 'application/json',
            'X-GitForge-Token': 'secret-token',
        });
    });

    it('sends no header outside Electron', async () => {
        delete (window as unknown as { gitforge?: unknown }).gitforge;
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
        vi.stubGlobal('fetch', fetchMock);
        const api = await import('../api');

        await api.getBranches('/repo');

        expect(fetchMock.mock.calls[0]).toHaveLength(1);
    });
});
