'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Loader2, Plus, Minus, Undo2 } from 'lucide-react';
import { getHunks, stageHunk, unstageHunk, discardHunk, ApiError, type GitDiffHunk } from '@/lib/api';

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
}: {
    hunk: GitDiffHunk;
    staged: boolean;
    busy: boolean;
    onStage: (hunk: GitDiffHunk) => void;
    onUnstage: (hunk: GitDiffHunk) => void;
    onDiscard: (hunk: GitDiffHunk) => void;
}) {
    return (
        <div className="border rounded-md overflow-hidden mb-3">
            <div className="flex items-center justify-between bg-muted/50 px-2 py-1 border-b">
                <span className="font-mono text-[10px] text-muted-foreground truncate">{hunk.header}</span>
                <div className="flex gap-1">
                    {staged ? (
                        <Button variant="outline" size="sm" className="h-6 px-2 text-[10px]" disabled={busy} onClick={() => onUnstage(hunk)}>
                            <Minus className="h-3 w-3 mr-1" /> Unstage
                        </Button>
                    ) : (
                        <>
                            <Button variant="outline" size="sm" className="h-6 px-2 text-[10px]" disabled={busy} onClick={() => onStage(hunk)}>
                                <Plus className="h-3 w-3 mr-1" /> Stage
                            </Button>
                            <Button variant="outline" size="sm" className="h-6 px-2 text-[10px] text-destructive" disabled={busy} onClick={() => onDiscard(hunk)}>
                                <Undo2 className="h-3 w-3 mr-1" /> Discard
                            </Button>
                        </>
                    )}
                </div>
            </div>
            <pre className="text-[11px] font-mono leading-5 overflow-x-auto m-0">
                {hunk.lines.map((line, i) => (
                    <div
                        key={i}
                        className={
                            line.origin === '+'
                                ? 'bg-green-500/15 text-green-700 dark:text-green-400 px-2'
                                : line.origin === '-'
                                    ? 'bg-red-500/15 text-red-700 dark:text-red-400 px-2'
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

                <div className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground mb-2">
                    Unstaged changes {unstaged.length > 0 && `(${unstaged.length} hunk${unstaged.length > 1 ? 's' : ''})`}
                </div>
                {unstaged.length === 0 && (
                    <div className="text-xs text-muted-foreground italic mb-3">No unstaged changes.</div>
                )}
                {unstaged.map(hunk => (
                    <HunkBlock
                        key={`u-${hunk.index}`}
                        hunk={hunk}
                        staged={false}
                        busy={busy}
                        onStage={handleStage}
                        onUnstage={handleUnstage}
                        onDiscard={handleDiscard}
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
                        key={`s-${hunk.index}`}
                        hunk={hunk}
                        staged={true}
                        busy={busy}
                        onStage={handleStage}
                        onUnstage={handleUnstage}
                        onDiscard={handleDiscard}
                    />
                ))}
            </div>
        </ScrollArea>
    );
}
