'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getGitHubStatus, startGitHubLogin, pollGitHubLogin, logoutGitHub, type DeviceFlow, type GitHubStatus } from '@/lib/api';

const CLIENT_ID_KEY = 'github_oauth_client_id'; // public identifier, not a secret
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function GitHubAuthPanel() {
    const [status, setStatus] = useState<GitHubStatus | null>(null);
    const [clientId, setClientId] = useState(() => (typeof window !== 'undefined' && localStorage.getItem(CLIENT_ID_KEY)) || '');
    const [flow, setFlow] = useState<DeviceFlow | null>(null);
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const current = useRef(''); // the flow still being polled

    const refresh = useCallback(
        () => getGitHubStatus().then(setStatus).catch(e => setMessage(errMsg(e))),
        []);

    const stop = useCallback(() => {
        current.current = '';
        if (timer.current) clearTimeout(timer.current);
        setFlow(null);
    }, []);

    useEffect(() => {
        refresh();
        return stop;
    }, [refresh, stop]);

    const poll = (flowId: string, interval: number) => {
        timer.current = setTimeout(async () => {
            try {
                const result = await pollGitHubLogin(flowId);
                if (current.current !== flowId) return;
                if (result.status === 'pending') return poll(flowId, result.interval);
                stop();
                setMessage(result.status === 'authorized' ? `Signed in as ${result.username}.`
                    : result.status === 'denied' ? 'Access was denied on GitHub.'
                        : 'The code expired. Start again.');
                refresh();
            } catch (e) {
                if (current.current !== flowId) return;
                stop();
                setMessage(errMsg(e));
            }
        }, interval * 1000);
    };

    const signIn = async () => {
        stop();
        setBusy(true);
        setMessage('');
        try {
            const started = await startGitHubLogin(clientId.trim() || undefined);
            localStorage.setItem(CLIENT_ID_KEY, clientId.trim());
            current.current = started.flowId;
            setFlow(started);
            poll(started.flowId, started.interval);
        } catch (e) {
            setMessage(errMsg(e));
        } finally {
            setBusy(false);
        }
    };

    const signOut = async () => {
        try {
            await logoutGitHub();
            setMessage('Signed out.');
        } catch (e) {
            setMessage(errMsg(e));
        }
        refresh();
    };

    return (
        <section className="space-y-2">
            <h3 className="font-medium text-sm">GitHub sign-in</h3>
            {status?.loggedIn ? (
                <div className="flex items-center justify-between text-sm">
                    <span>Signed in{status.username ? ` as ${status.username}` : ''}</span>
                    <Button size="sm" variant="outline" onClick={signOut}>Sign out</Button>
                </div>
            ) : (
                <>
                    <Label htmlFor="github-client-id" className="text-xs">
                        OAuth app client ID{status?.configured ? ' (optional, one is configured)' : ''}
                    </Label>
                    <div className="flex gap-2">
                        <Input id="github-client-id" value={clientId} onChange={e => setClientId(e.target.value)} placeholder="Iv1.xxxxxxxx" />
                        <Button size="sm" onClick={signIn} disabled={busy || (!clientId.trim() && !status?.configured)}>Sign in</Button>
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                        Needs a GitHub OAuth app with device flow enabled. The token is kept by your git credential helper.
                    </p>
                </>
            )}
            {flow && (
                <div className="rounded border p-3 text-center space-y-1">
                    <div className="font-mono text-2xl tracking-widest select-all">{flow.userCode}</div>
                    <a href={flow.verificationUri} target="_blank" rel="noreferrer" className="text-xs underline">{flow.verificationUri}</a>
                    <div className="text-[10px] text-muted-foreground">Enter the code on GitHub. Waiting for approval...</div>
                    <Button size="sm" variant="ghost" onClick={stop}>Cancel</Button>
                </div>
            )}
            {message && <p role="status" className="text-xs">{message}</p>}
        </section>
    );
}
