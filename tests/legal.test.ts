import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultVoice } from '../src/game/settings';

const read = (f: string) => readFileSync(resolve(import.meta.dirname, '..', f), 'utf8');

describe('legal notices', () => {
  // The provider details are filled in before publishing. Deploys run the tests, so placeholders block a release.
  it.each(['impressum.html', 'datenschutz.html'])('%s has the provider details filled in', (file) => {
    expect(read(file)).not.toMatch(/\[\[[A-Z_]+\]\]/);
  });

  it('is linked from the start page and the game, and built with the site', () => {
    for (const file of ['index.html', 'play.html']) {
      const html = read(file);
      expect(html).toContain('impressum.html');
      expect(html).toContain('datenschutz.html');
    }
    const config = read('vite.config.ts');
    expect(config).toContain('impressum.html');
    expect(config).toContain('datenschutz.html');
  });

  it('does not contact third parties for voices unless the visitor chooses neural voices', () => {
    expect(defaultVoice()).toBe('browser');
  });
});
