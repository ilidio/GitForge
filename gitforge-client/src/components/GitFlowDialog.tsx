'use client';

import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getConfig, setConfig } from '@/lib/electron';
import { createBranch, checkout, finishGitFlow, ApiError, type GitFlowFinish } from '@/lib/api';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2, GitBranch, Play } from 'lucide-react';

// Narrow unknown errors to a printable message
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function parseConflict(body: string): { message: string; conflicts: string[] } | null {
    try {
        const parsed = JSON.parse(body);
        return Array.isArray(parsed.conflicts) ? parsed : null;
    } catch {
        return null; // other 409s are plain text
    }
}

interface GitFlowDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    repoPath: string;
    onRefresh: () => void;
}

export default function GitFlowDialog({ open, onOpenChange, repoPath, onRefresh }: GitFlowDialogProps) {
    const [isInitialized, setIsInitialized] = useState(false);
    const [loading, setLoading] = useState(false);
    
    // Config
    const [masterBranch, setMasterBranch] = useState('master');
    const [developBranch, setDevelopBranch] = useState('develop');
    const [featurePrefix, setFeaturePrefix] = useState('feature/');
    const [releasePrefix, setReleasePrefix] = useState('release/');
    const [hotfixPrefix, setHotfixPrefix] = useState('hotfix/');

    // Actions
    const [featureName, setFeatureName] = useState('');
    const [releaseName, setReleaseName] = useState('');
    const [hotfixName, setHotfixName] = useState('');

    useEffect(() => {
        if (open && repoPath) {
            checkInit();
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load-on-open effect; adding the loader fn would re-run on every render
    }, [open, repoPath]);

    const checkInit = async () => {
        setLoading(true);
        try {
            const config = await getConfig(repoPath);
            const lines = config.split('\n');
            const hasMaster = lines.some((l: string) => l.startsWith('gitflow.branch.master='));
            const hasDevelop = lines.some((l: string) => l.startsWith('gitflow.branch.develop='));
            
            if (hasMaster && hasDevelop) {
                setIsInitialized(true);
                // Use the configured branches and prefixes, not the defaults
                const load = (key: string, set: (value: string) => void) => {
                    const line = lines.find((l: string) => l.startsWith(`${key}=`));
                    if (line) set(line.slice(key.length + 1).trim());
                };
                load('gitflow.branch.master', setMasterBranch);
                load('gitflow.branch.develop', setDevelopBranch);
                load('gitflow.prefix.feature', setFeaturePrefix);
                load('gitflow.prefix.release', setReleasePrefix);
                load('gitflow.prefix.hotfix', setHotfixPrefix);
            } else {
                setIsInitialized(false);
            }
        } catch (e) {
            console.error(e);
        } finally {
            setLoading(false);
        }
    };

    const handleInit = async () => {
        setLoading(true);
        try {
            await setConfig(repoPath, 'gitflow.branch.master', masterBranch);
            await setConfig(repoPath, 'gitflow.branch.develop', developBranch);
            await setConfig(repoPath, 'gitflow.prefix.feature', featurePrefix);
            await setConfig(repoPath, 'gitflow.prefix.release', releasePrefix);
            await setConfig(repoPath, 'gitflow.prefix.hotfix', hotfixPrefix);
            
            // Ensure branches exist
            try { await createBranch(repoPath, masterBranch); } catch {}
            try { await createBranch(repoPath, developBranch); } catch {}
            
            setIsInitialized(true);
            onRefresh();
        } catch {
            alert('Failed to initialize Git Flow');
        } finally {
            setLoading(false);
        }
    };

    const startBranch = async (base: string, name: string, reset: () => void) => {
        setLoading(true);
        try {
            await checkout(repoPath, base);
            await createBranch(repoPath, name);
            await checkout(repoPath, name);
            reset();
            onOpenChange(false);
        } catch (e) {
            alert(errMsg(e));
        } finally {
            setLoading(false);
            onRefresh(); // the first checkout may have succeeded even if a later step failed
        }
    };

    const [keepBranch, setKeepBranch] = useState(false);
    const [tagMessage, setTagMessage] = useState('');

    // A conflict leaves the merge for the user to resolve and commit; running
    // finish again with the same name completes the remaining steps.
    const finish = async (type: GitFlowFinish['type'], name: string, reset: () => void) => {
        setLoading(true);
        try {
            const result = await finishGitFlow({
                repoPath, type, name, keepBranch,
                tagMessage: type !== 'feature' && tagMessage ? tagMessage : undefined,
            });
            reset();
            setTagMessage('');
            onOpenChange(false);
            alert(`Finished ${result.branch}${result.tag ? ` (tag ${result.tag})` : ''}.`);
        } catch (e) {
            const conflict = e instanceof ApiError && e.status === 409 ? parseConflict(e.message) : null;
            if (conflict) {
                onOpenChange(false);
                alert(`${conflict.message}\n\nConflicts:\n${conflict.conflicts.join('\n')}`);
            } else {
                alert(errMsg(e));
            }
        } finally {
            setLoading(false);
            onRefresh();
        }
    };

    const finishControls = (type: GitFlowFinish['type'], name: string, reset: () => void) => (
        <div className="space-y-2 border-t pt-3">
            {type !== 'feature' && (
                <Input value={tagMessage} onChange={e => setTagMessage(e.target.value)} placeholder="Tag message (optional)" />
            )}
            <div className="flex items-center gap-2">
                <Checkbox id={`keep-${type}`} checked={keepBranch} onCheckedChange={c => setKeepBranch(!!c)} />
                <label htmlFor={`keep-${type}`} className="text-xs">Keep the branch</label>
            </div>
            <Button variant="outline" className="w-full capitalize" onClick={() => finish(type, name, reset)} disabled={!name}>
                Finish {type}
            </Button>
        </div>
    );

    const startFeature = () => {
        if (featureName) startBranch(developBranch, `${featurePrefix}${featureName}`, () => setFeatureName(''));
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <GitBranch className="h-5 w-5 text-primary" />
                        Git Flow
                    </DialogTitle>
                    <DialogDescription>
                        Standardize your branching workflow.
                    </DialogDescription>
                </DialogHeader>

                {loading ? (
                    <div className="flex justify-center py-8"><Loader2 className="animate-spin" /></div>
                ) : !isInitialized ? (
                    <div className="space-y-4">
                        <div className="space-y-2">
                            <Label>Master Branch</Label>
                            <Input value={masterBranch} onChange={e => setMasterBranch(e.target.value)} />
                        </div>
                        <div className="space-y-2">
                            <Label>Develop Branch</Label>
                            <Input value={developBranch} onChange={e => setDevelopBranch(e.target.value)} />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            <div className="space-y-1">
                                <Label className="text-xs">Feature Prefix</Label>
                                <Input value={featurePrefix} onChange={e => setFeaturePrefix(e.target.value)} className="text-xs" />
                            </div>
                            <div className="space-y-1">
                                <Label className="text-xs">Release Prefix</Label>
                                <Input value={releasePrefix} onChange={e => setReleasePrefix(e.target.value)} className="text-xs" />
                            </div>
                            <div className="space-y-1">
                                <Label className="text-xs">Hotfix Prefix</Label>
                                <Input value={hotfixPrefix} onChange={e => setHotfixPrefix(e.target.value)} className="text-xs" />
                            </div>
                        </div>
                        <Button className="w-full" onClick={handleInit}>Initialize Git Flow</Button>
                    </div>
                ) : (
                    <Tabs defaultValue="feature">
                        <TabsList className="grid w-full grid-cols-3">
                            <TabsTrigger value="feature">Feature</TabsTrigger>
                            <TabsTrigger value="release">Release</TabsTrigger>
                            <TabsTrigger value="hotfix">Hotfix</TabsTrigger>
                        </TabsList>
                        
                        <TabsContent value="feature" className="space-y-4 py-4">
                            <div className="space-y-2">
                                <Label>Feature Name</Label>
                                <div className="flex items-center gap-2">
                                    <span className="text-sm font-mono text-muted-foreground">{featurePrefix}</span>
                                    <Input value={featureName} onChange={e => setFeatureName(e.target.value)} placeholder="login-page" />
                                </div>
                            </div>
                            <Button className="w-full" onClick={startFeature} disabled={!featureName}>
                                <Play className="w-4 h-4 mr-2" /> Start Feature
                            </Button>
                            <p className="text-xs text-muted-foreground text-center">
                                Creates a new branch from <strong>{developBranch}</strong>.
                            </p>
                            {finishControls('feature', featureName, () => setFeatureName(''))}
                        </TabsContent>
                        
                        {/* Similar tabs for Release (from develop) and Hotfix (from master) */}
                         <TabsContent value="release" className="space-y-4 py-4">
                            <div className="space-y-2">
                                <Label>Release Version</Label>
                                <div className="flex items-center gap-2">
                                    <span className="text-sm font-mono text-muted-foreground">{releasePrefix}</span>
                                    <Input value={releaseName} onChange={e => setReleaseName(e.target.value)} placeholder="1.0.0" />
                                </div>
                            </div>
                            <Button className="w-full" onClick={() => {
                                if (releaseName) startBranch(developBranch, `${releasePrefix}${releaseName}`, () => setReleaseName(''));
                            }} disabled={!releaseName}>
                                <Play className="w-4 h-4 mr-2" /> Start Release
                            </Button>
                             <p className="text-xs text-muted-foreground text-center">
                                Creates a new branch from <strong>{developBranch}</strong>.
                            </p>
                            {finishControls('release', releaseName, () => setReleaseName(''))}
                        </TabsContent>

                        <TabsContent value="hotfix" className="space-y-4 py-4">
                            <div className="space-y-2">
                                <Label>Hotfix Version</Label>
                                <div className="flex items-center gap-2">
                                    <span className="text-sm font-mono text-muted-foreground">{hotfixPrefix}</span>
                                    <Input value={hotfixName} onChange={e => setHotfixName(e.target.value)} placeholder="1.0.1" />
                                </div>
                            </div>
                            <Button className="w-full" onClick={() => {
                                if (hotfixName) startBranch(masterBranch, `${hotfixPrefix}${hotfixName}`, () => setHotfixName(''));
                            }} disabled={!hotfixName}>
                                <Play className="w-4 h-4 mr-2" /> Start Hotfix
                            </Button>
                             <p className="text-xs text-muted-foreground text-center">
                                Creates a new branch from <strong>{masterBranch}</strong>.
                            </p>
                            {finishControls('hotfix', hotfixName, () => setHotfixName(''))}
                        </TabsContent>
                    </Tabs>
                )}
            </DialogContent>
        </Dialog>
    );
}
