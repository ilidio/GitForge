import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as electron from '../electron';

describe('electron lib wrappers', () => {
  const ipcRenderer = (window as unknown as { gitforge: { invoke: ReturnType<typeof vi.fn> } }).gitforge;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getLog invokes git:log and parses output', async () => {
    ipcRenderer.invoke.mockResolvedValue('SHA1\x1fAuthor1\x1fDate1\x1fa | b\x1fG\nSHA2\x1fAuthor2\x1fDate2\x1fMsg2\x1fN');
    
    const log = await electron.getLog('/path', 10);
    
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('git:log', { repoPath: '/path', count: 10 });
    expect(log).toHaveLength(2);
    expect(log[0]).toEqual({
      id: 'SHA1',
      author: 'Author1',
      timestamp: 'Date1',
      message: 'a | b',
      signature: 'G'
    });
  });

  it('getRepoStatus invokes git:status and branches, then parses porcelain output', async () => {
    // First call: git:status
    ipcRenderer.invoke.mockResolvedValueOnce('M  staged.txt\0 M unstaged.txt\0?? untracked.txt\0R  novo ação.txt\0old.txt\0');
    // Second call: git:branches (via getBranches)
    ipcRenderer.invoke.mockResolvedValueOnce('SHA1|refs/heads/master|*');
    
    const status = await electron.getRepoStatus('/path');
    
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('git:status', '/path');
    expect(status.head).toBe('master');
    expect(status.files).toHaveLength(4);
    expect(status.files[3]).toMatchObject({ path: 'novo ação.txt', oldPath: 'old.txt', status: 'Staged' });
    expect(status.files[0]).toMatchObject({ path: 'staged.txt', status: 'Staged' });
    expect(status.files[1]).toMatchObject({ path: 'unstaged.txt', status: 'Unstaged' });
    expect(status.files[2]).toMatchObject({ path: 'untracked.txt', status: 'Untracked' });
  });

  it('getBranches invokes git:branches and parses output', async () => {
    ipcRenderer.invoke.mockResolvedValue('SHA1|refs/heads/master|*\nSHA2|refs/remotes/origin/main| ');
    
    const branches = await electron.getBranches('/path');
    
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('git:branches', '/path');
    expect(branches).toHaveLength(2);
    expect(branches[0]).toEqual({ name: 'master', commitId: 'SHA1', isCurrentRepositoryHead: true, isRemote: false });
    expect(branches[1]).toEqual({ name: 'origin/main', commitId: 'SHA2', isCurrentRepositoryHead: false, isRemote: true });
  });
});
