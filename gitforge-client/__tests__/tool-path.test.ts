// @vitest-environment node
import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';

const { withToolDirs } = createRequire(import.meta.url)('../tool-path.js');

describe('withToolDirs', () => {
    it('appends package manager directories to the Finder PATH, without duplicates', () => {
        expect(withToolDirs('/usr/bin:/bin:/usr/local/bin', 'darwin'))
            .toBe('/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:/opt/local/bin');
    });

    it('leaves the Windows PATH alone', () => {
        expect(withToolDirs('C:\\Windows;C:\\Git', 'win32')).toBe('C:\\Windows;C:\\Git');
    });
});
