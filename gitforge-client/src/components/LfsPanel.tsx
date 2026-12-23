'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getLfsStatus, trackLfs, pullLfs, type LfsStatus } from '@/lib/api';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function LfsPanel({ repoPath }: { repoPath: string }) {
    const [status, setStatus] = useState<LfsStatus | null>(null);
    const [pattern, setPattern] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);

    const load = useCallback(
        () => getLfsStatus(repoPath).then(setStatus).catch(e => setMessage(errMsg(e))),
        [repoPath]);
    useEffect(() => { load(); }, [load]);

    const run = async (action: () => Promise<void>, done: string) => {
        setBusy(true);
        setMessage('');
        try {
            await action();
            setMessage(done);
        } catch (e) {
            setMessage(errMsg(e));
        }
        await load();
        setBusy(false);
    };

    if (!status) return <p className="text-xs text-muted-foreground">{message || 'Loading...'}</p>;

    return (
        <section className="space-y-3">
            {!status.installed && (
                <p className="text-xs text-amber-700 dark:text-amber-400">git-lfs is not installed. Install it to track or download large files.</p>
            )}
            <div>
                <h3 className="font-medium text-sm">Tracked patterns</h3>
                <div className="font-mono text-xs">{status.patterns.join(', ') || <span className="text-muted-foreground italic">None</span>}</div>
            </div>
            <div className="flex gap-2">
                <Input aria-label="Pattern" placeholder="Pattern (e.g. *.psd)" value={pattern} onChange={e => setPattern(e.target.value)} />
                <Button size="sm" disabled={busy || !status.installed || !pattern.trim()}
                    onClick={() => run(async () => { await trackLfs(repoPath, pattern.trim()); setPattern(''); }, 'Pattern added to .gitattributes.')}>
                    Track
                </Button>
            </div>
            <div>
                <div className="flex justify-between items-center">
                    <h3 className="font-medium text-sm">Files ({status.files.length})</h3>
                    <Button size="sm" variant="outline" disabled={busy || !status.installed || !status.used}
                        onClick={() => run(() => pullLfs(repoPath), 'LFS files downloaded.')}>
                        Pull LFS files
                    </Button>
                </div>
                <ul className="max-h-40 overflow-y-auto font-mono text-xs">
                    {status.files.map(file => (
                        <li key={file.path} className="flex justify-between gap-2">
                            <span className="truncate">{file.path}</span>
                            <span className="text-muted-foreground">{file.downloaded ? 'downloaded' : 'pointer only'}</span>
                        </li>
                    ))}
                </ul>
            </div>
            {message && <p role="status" className="text-xs">{message}</p>}
        </section>
    );
}
