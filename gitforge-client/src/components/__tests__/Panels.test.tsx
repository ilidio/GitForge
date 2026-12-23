import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GitHubAuthPanel from '../GitHubAuthPanel';
import HunkView from '../HunkView';
import * as api from '@/lib/api';

vi.mock('@/lib/api', () => ({
    ApiError: class extends Error {},
    getGitHubStatus: vi.fn(), startGitHubLogin: vi.fn(), pollGitHubLogin: vi.fn(), logoutGitHub: vi.fn(),
    getHunks: vi.fn(), stageHunk: vi.fn(), unstageHunk: vi.fn(), discardHunk: vi.fn(), applyLines: vi.fn(),
}));

afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
});

describe('GitHubAuthPanel', () => {
    it('shows the user code and polls at the interval until authorized', async () => {
        vi.useFakeTimers();
        vi.mocked(api.getGitHubStatus).mockResolvedValue({ configured: true, loggedIn: false, username: null });
        vi.mocked(api.startGitHubLogin).mockResolvedValue({ flowId: 'f', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5 });
        vi.mocked(api.pollGitHubLogin)
            .mockResolvedValueOnce({ status: 'pending', interval: 10, username: null })
            .mockResolvedValueOnce({ status: 'authorized', interval: 10, username: 'octocat' });
        render(<GitHubAuthPanel />);
        await act(async () => {});

        await act(async () => { fireEvent.click(screen.getByText('Sign in')); });
        expect(screen.getByText('ABCD-1234')).toBeTruthy();

        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(api.pollGitHubLogin).toHaveBeenCalledTimes(1);
        await act(() => vi.advanceTimersByTimeAsync(9000)); // slowed down to 10s
        expect(api.pollGitHubLogin).toHaveBeenCalledTimes(1);
        await act(() => vi.advanceTimersByTimeAsync(1000));

        expect(screen.getByText('Signed in as octocat.')).toBeTruthy();
    });
});

describe('HunkView line selection', () => {
    it('stages only the clicked lines', async () => {
        const hunk = {
            index: 0, id: 'h', header: '@@ -1 +1,2 @@',
            lines: [
                { origin: ' ', content: 'keep', oldLineNumber: 1, newLineNumber: 1 },
                { origin: '+', content: 'first', oldLineNumber: null, newLineNumber: 2 },
                { origin: '+', content: 'second', oldLineNumber: null, newLineNumber: 3 },
            ],
        };
        vi.mocked(api.getHunks).mockImplementation(async (_r, path, staged) => ({ path, isBinary: false, hunks: staged ? [] : [hunk] }));
        render(<HunkView repoPath="/r" filePath="a.txt" onChanged={() => {}} />);

        fireEvent.click(await screen.findByText('second'));
        await act(async () => { fireEvent.click(screen.getByText('Stage 1 line')); });

        expect(api.applyLines).toHaveBeenCalledWith('stage', '/r', 'a.txt', hunk, [2]);
        expect(api.stageHunk).not.toHaveBeenCalled();
    });
});
