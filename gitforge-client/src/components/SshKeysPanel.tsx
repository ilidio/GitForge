'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getSshKeys, generateSshKey, type SshKey } from '@/lib/api';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function SshKeysPanel() {
    const [keys, setKeys] = useState<SshKey[]>([]);
    const [name, setName] = useState('');
    const [comment, setComment] = useState('');
    const [passphrase, setPassphrase] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);

    const load = () => getSshKeys().then(setKeys).catch(e => setMessage(errMsg(e)));
    useEffect(() => { load(); }, []);

    const copy = async (key: SshKey) => {
        try {
            await navigator.clipboard.writeText(key.publicKey);
            setMessage(`Copied the public key of ${key.name}.`);
        } catch {
            setMessage('Could not copy. Select the key and copy it manually.');
        }
    };

    const generate = async () => {
        setBusy(true);
        setMessage('');
        try {
            await generateSshKey(name.trim(), comment.trim() || undefined, passphrase || undefined);
            setName('');
            setComment('');
            setPassphrase('');
            await load();
        } catch (e) {
            setMessage(errMsg(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="space-y-2">
            <h3 className="font-medium text-sm">SSH keys</h3>
            <ul className="space-y-1 max-h-32 overflow-y-auto">
                {keys.map(key => (
                    <li key={key.path} className="flex items-center gap-2 text-xs">
                        <span className="font-mono flex-shrink-0">{key.name}</span>
                        <span className="font-mono text-muted-foreground truncate flex-1 select-all" title={key.publicKey}>{key.publicKey}</span>
                        <Button size="sm" variant="outline" className="h-6" onClick={() => copy(key)}>Copy</Button>
                    </li>
                ))}
                {keys.length === 0 && <li className="text-xs text-muted-foreground italic">No public keys found.</li>}
            </ul>
            <div className="flex gap-2">
                <Input aria-label="Key name" placeholder="Key name (e.g. id_ed25519)" value={name} onChange={e => setName(e.target.value)} />
                <Input aria-label="Comment" placeholder="Comment" value={comment} onChange={e => setComment(e.target.value)} />
                <Input aria-label="Passphrase" type="password" placeholder="Passphrase" value={passphrase} onChange={e => setPassphrase(e.target.value)} />
                <Button size="sm" onClick={generate} disabled={busy || !name.trim()}>Generate</Button>
            </div>
            <p className="text-[10px] text-muted-foreground">A key with a passphrase has to be loaded into ssh-agent before GitForge can use it.</p>
            {message && <p role="status" className="text-xs">{message}</p>}
        </section>
    );
}
