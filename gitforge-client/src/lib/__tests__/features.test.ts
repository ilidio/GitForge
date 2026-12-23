import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyLines, commitChanges, getHistory } from '../api';
import { signatureInfo } from '../signature';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const commit = (i: number) => ({ id: `${i}`, author: 'a', message: 'm' });
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => commit(from + i));

afterEach(() => vi.unstubAllGlobals());

describe('history paging', () => {
    it('reads as many pages as the limit needs', async () => {
        const fetch = vi.fn()
            .mockResolvedValueOnce(json({ commits: range(0, 500), hasMore: true }))
            .mockResolvedValueOnce(json({ commits: range(500, 100), hasMore: true }));
        vi.stubGlobal('fetch', fetch);

        const result = await getHistory('/r', 600);

        expect(result.commits).toHaveLength(600);
        expect(result.hasMore).toBe(true);
        expect(fetch.mock.calls[1][0]).toContain('skip=500&count=100');
    });

    it('stops at the end of the history', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ commits: range(0, 3), hasMore: false })));
        expect(await getHistory('/r', 50)).toEqual({ commits: range(0, 3), hasMore: false });
    });
});

describe('requests', () => {
    it('sends the selected lines with the hunk identity', async () => {
        const fetch = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
        vi.stubGlobal('fetch', fetch);

        await applyLines('discard', '/r', 'a.txt', { index: 1, id: 'h', header: '@@', lines: [] }, [2, 3]);

        expect(fetch.mock.calls[0][0]).toContain('/repository/lines/discard');
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ repoPath: '/r', filePath: 'a.txt', hunkIndex: 1, hunkId: 'h', lines: [2, 3] });
    });

    it('leaves signing to the repository config unless chosen', async () => {
        const fetch = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
        vi.stubGlobal('fetch', fetch);

        await commitChanges('/r', 'm', 'n', 'e');
        await commitChanges('/r', 'm', 'n', 'e', false, true);

        expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty('sign');
        expect(JSON.parse(fetch.mock.calls[1][1].body).sign).toBe(true);
    });
});

describe('signature badges', () => {
    it('shows nothing for unsigned commits', () => {
        expect(signatureInfo('N')).toBeNull();
        expect(signatureInfo(undefined)).toBeNull();
        expect(signatureInfo('G')?.ok).toBe(true);
        expect(signatureInfo('E')?.ok).toBe(false);
    });
});
