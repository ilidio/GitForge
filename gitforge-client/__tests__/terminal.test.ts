// @vitest-environment node
import os from 'os';
import { createRequire } from 'module';
import { afterAll, describe, expect, it, vi } from 'vitest';

const { createTerminals } = createRequire(import.meta.url)('../terminal.js');
const terminals = createTerminals();
afterAll(() => terminals.killAll());

describe.skipIf(process.platform === 'win32')('terminal', () => {
    it('runs what is typed, interrupts with Ctrl+C and leaves no old shell behind', async () => {
        let output = '';
        const contents = { send: (channel: string, data?: string) => { if (channel === 'terminal:data') output += data; } };
        const type = (text: string) => terminals.input(contents, text);
        const sees = (pattern: RegExp) => vi.waitFor(() => expect(output).toMatch(pattern), { timeout: 4000 });

        terminals.spawn(contents, os.tmpdir());
        type('echo pid=$$; echo abX\x7fc\r');
        await sees(/pid=\d+\r?\nabc/);
        const first = Number(/pid=(\d+)/.exec(output)![1]);

        type('sleep 30\r');
        await new Promise(resolve => setTimeout(resolve, 300));
        type('\x03');
        type('echo back-$((1+1))\r');
        await sees(/back-2/);

        terminals.spawn(contents, os.tmpdir());
        await vi.waitFor(() => expect(() => process.kill(first, 0)).toThrow());
        expect(output).not.toContain('no job control');
    }, 10000);
});
