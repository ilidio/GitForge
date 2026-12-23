'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Loader2, Plus, Minus, Undo2 } from 'lucide-react';
import { getHunks, stageHunk, unstageHunk, discardHunk, applyLines, ApiError, type GitDiffHunk } from '@/lib/api';

interface HunkViewProps {
    repoPath: string;
    filePath: string;
    /** Called after any hunk operation so the parent can refresh file status. */
    onChanged: () => void;
}

function HunkBlock({
    hunk,
    staged,
    busy,
    onStage,
    onUnstage,
    onDiscard,
    onLines,
}: {
    hunk: GitDiffHunk;
    staged: boolean;
    busy: boolean;
    onStage: (hunk: GitDiffHunk) => void;
    onUnstage: (hunk: GitDiffHunk) => void;
    onDiscard: (hunk: GitDiffHunk) => void;
    onLines: (action: 'stage' | 'unstage' | 'discard', hunk: GitDiffHunk, lines: number[]) => void;
}) {
    // Indexes into hunk.lines. The block is keyed by hunk id, so a reload resets it.
    const [selected, setSelected] = useState<number[]>([]);
    const toggle = (i: number) => setSelected(s => s.includes(i) ? s.filter(x => x !== i) : [...s, i]);
    const count = selected.length;
    const what = count ? ` ${count} line${count > 1 ? 's' : ''}` : '';
    const act = (action: 'stage' | 'unstage' | 'discard', whole: (h: GitDiffHunk) => void) =>
        count ? onLines(action, hunk, selected) : whole(hunk);

    return (
        <div className="border rounded-md overflow-hidden mb-3">
            <div className="flex items-center justify-between bg-muted/50 px-2 py-1 border-b">
                <span className="font-mono text-[10px] text-muted-foreground truncate">{hunk.header}</span>
                <div className="flex gap-1">
                    {staged ? (
                        <Button variant="outline" size="sm" className="h-6 px-2 text-[10px]" disabled={busy} onClick={() => act('unstage', onUnstage)}>
                            <Minus className="h-3 w-3 mr-1" /> Unstage{what}
                        </Button>
                    ) : (
                        <>
                            <Button variant="outline" size="sm" className="h-6 px-2 text-[10px]" disabled={busy} onClick={() => act('stage', onStage)}>
                                <Plus className="h-3 w-3 mr-1" /> Stage{what}
                            </Button>
                            <Button variant="outline" size="sm" className="h-6 px-2 text-[10px] text-destructive" disabled={busy} onClick={() => act('discard', onDiscard)}>
                                <Undo2 className="h-3 w-3 mr-1" /> Discard{what}
                            </Button>
                        </>
                    )}
                </div>
            </div>
            <pre className="text-[11px] font-mono leading-5 overflow-x-auto m-0">
                {hunk.lines.map((line, i) => (
                    <div
                        key={i}
                        {...(line.origin === '+' || line.origin === '-' ? {
                            role: 'checkbox',
                            'aria-checked': selected.includes(i),
                            tabIndex: 0,
                            title: 'Select this line',
                            onClick: () => toggle(i),
                            onKeyDown: (e: React.KeyboardEvent) => {
                                if (e.key === ' ' || e.key === 'Enter') {
                                    e.preventDefault();
                                    toggle(i);
                                }
                            },
                        } : {})}
                        style={selected.includes(i) ? { boxShadow: 'inset 3px 0 0 var(--primary)', filter: 'brightness(1.35) saturate(1.5)' } : undefined}
                        data-selected={selected.includes(i) || undefined}
                        className={
                            line.origin === '+'
                                ? 'bg-green-500/15 text-green-700 dark:text-green-400 px-2 cursor-pointer'
                                : line.origin === '-'
                                    ? 'bg-red-500/15 text-red-700 dark:text-red-400 px-2 cursor-pointer'
                                    : 'px-2 text-muted-foreground'
                        }
                    >
                        <span className="select-none inline-block w-8 text-right pr-2 opacity-50">
                            {line.oldLineNumber ?? line.newLineNumber ?? ''}
                        </span>
                        <span className="select-none inline-block w-4">{line.origin === ' ' ? '' : line.origin}</span>
                        {line.content}
                    </div>
                ))}
            </pre>
        </div>
    );
}

export default function HunkView({ repoPath, filePath, onChanged }: HunkViewProps) {
    const [unstaged, setUnstaged] = useState<GitDiffHunk[]>([]);
    const [staged, setStaged] = useState<GitDiffHunk[]>([]);
    const [isBinary, setIsBinary] = useState(false);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const [unstagedData, stagedData] = await Promise.all([
                getHunks(repoPath, filePath, false),
                getHunks(repoPath, filePath, true),
            ]);
            setUnstaged(unstagedData.hunks);
            setStaged(stagedData.hunks);
            setIsBinary(unstagedData.isBinary || stagedData.isBinary);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load hunks');
        } finally {
            setLoading(false);
        }
    }, [repoPath, filePath]);

    useEffect(() => {
        load();
    }, [load]);

    const run = async (action: () => Promise<void>) => {
        setBusy(true);
        setError('');
        try {
            await action();
            await load();
            onChanged();
        } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
                await load();
                setError('The file changed since these hunks were loaded. They have been reloaded; please try again.');
                onChanged();
            } else {
                setError(err instanceof Error ? err.message : 'Hunk operation failed');
            }
        } finally {
            setBusy(false);
        }
    };

    const handleStage = (hunk: GitDiffHunk) => run(() => stageHunk(repoPath, filePath, hunk));
    const handleUnstage = (hunk: GitDiffHunk) => run(() => unstageHunk(repoPath, filePath, hunk));
    const handleDiscard = (hunk: GitDiffHunk) => {
        if (!confirm('Discard this hunk? The change will be lost.')) return;
        run(() => discardHunk(repoPath, filePath, hunk));
    };
    const handleLines = (action: 'stage' | 'unstage' | 'discard', hunk: GitDiffHunk, lines: number[]) => {
        if (action === 'discard' && !confirm(`Discard ${lines.length} selected line(s)? The change will be lost.`)) return;
        run(() => applyLines(action, repoPath, filePath, hunk, lines));
    };

    if (loading) {
        return (
            <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading hunks...
            </div>
        );
    }

    if (isBinary) {
        return (
            <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                Hunk staging is not available for binary files.
            </div>
        );
    }

    return (
        <ScrollArea className="h-full">
            <div className="p-2">
                {error && (
                    <div className="mb-3 p-2 rounded bg-destructive/10 text-destructive text-xs">{error}</div>
                )}

                <p className="text-[10px] text-muted-foreground mb-2">Click changed lines to act on just those.</p>

                <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground mb-2">
                    Unstaged changes {unstaged.length > 0 && `(${unstaged.length} hunk${unstaged.length > 1 ? 's' : ''})`}
                </div>
                {unstaged.length === 0 && (
                    <div className="text-xs text-muted-foreground italic mb-3">No unstaged changes.</div>
                )}
                {unstaged.map(hunk => (
                    <HunkBlock
                        key={`u-${hunk.index}-${hunk.id}`}
                        hunk={hunk}
                        staged={false}
                        busy={busy}
                        onStage={handleStage}
                        onUnstage={handleUnstage}
                        onDiscard={handleDiscard}
                        onLines={handleLines}
                    />
                ))}

                <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground mb-2 mt-4">
                    Staged changes {staged.length > 0 && `(${staged.length} hunk${staged.length > 1 ? 's' : ''})`}
                </div>
                {staged.length === 0 && (
                    <div className="text-xs text-muted-foreground italic">No staged changes.</div>
                )}
                {staged.map(hunk => (
                    <HunkBlock
                        key={`s-${hunk.index}-${hunk.id}`}
                        hunk={hunk}
                        staged={true}
                        busy={busy}
                        onStage={handleStage}
                        onUnstage={handleUnstage}
                        onDiscard={handleDiscard}
                        onLines={handleLines}
                    />
                ))}
            </div>
        </ScrollArea>
    );
}
