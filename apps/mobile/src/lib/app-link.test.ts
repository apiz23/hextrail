import { describe, expect, it } from 'vitest';
import { parseAppLink } from './app-link.js';

describe('parseAppLink', () => {
  it('maps the widget link to Stats', () => {
    expect(parseAppLink('t3app://stats')).toEqual({ name: 'Stats' });
  });

  it('ignores everything else', () => {
    for (const url of [
      null,
      '',
      't3app://pair',
      't3app://threads',
      't3app://stats/a',
      't3app://stats?x=1',
      'https://example.com/stats',
    ]) {
      expect(parseAppLink(url)).toBeNull();
    }
  });
});
