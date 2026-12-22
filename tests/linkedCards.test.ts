import { describe, expect, it } from 'vitest';
import {
  computeProgress,
  safeTrelloUrl,
  getInverseRelation,
  isDoneCard,
  normalizeLinks,
  parseCardIdentifier,
  summarizeBadges,
} from '../src/linkedCards';
import type { LinkedCard, ResolvedLinkedCard } from '../src/types';

const baseLink: LinkedCard = {
  id: 'card-1',
  shortLink: 'abc123',
  url: 'https://trello.com/c/abc123/card',
  relation: 'blocks',
  createdAt: '2026-06-16T10:00:00.000Z',
  createdBy: 'Gautier',
};

describe('linked card relations', () => {
  it('maps inverse relations', () => {
    expect(getInverseRelation('blocks')).toBe('isBlockedBy');
    expect(getInverseRelation('isBlockedBy')).toBe('blocks');
    expect(getInverseRelation('parentOf')).toBe('childOf');
    expect(getInverseRelation('relatesTo')).toBe('relatesTo');
  });

});

describe('card identifier parsing', () => {
  it('extracts shortLink from a Trello card URL', () => {
    expect(parseCardIdentifier('https://trello.com/c/aB12cdEf/42-title')).toEqual({
      shortLink: 'aB12cdEf',
      url: 'https://trello.com/c/aB12cdEf/42-title',
    });
  });

  it('accepts a shortLink without URL', () => {
    expect(parseCardIdentifier('aB12cd')).toEqual({ shortLink: 'aB12cd' });
  });

  it('rejects invalid input', () => {
    expect(parseCardIdentifier('not a trello card')).toBeNull();
  });
});

describe('pluginData link collection', () => {
  it('normalizes valid links and ignores invalid data', () => {
    expect(normalizeLinks([baseLink, { id: 'bad' }, null])).toEqual([baseLink]);
  });

  it('summarizes badge counts', () => {
    expect(summarizeBadges([baseLink, { ...baseLink, id: '2', shortLink: 'def456', relation: 'isBlockedBy' }])).toEqual({
      total: 2,
      blockers: 1,
      blocking: 1,
    });
  });

});

describe('progress', () => {
  const child = (relation: LinkedCard['relation'], listName?: string, error?: ResolvedLinkedCard['error']): ResolvedLinkedCard => ({
    link: { ...baseLink, relation },
    listName,
    error,
  });

  it('detects done lists case-insensitively', () => {
    expect(isDoneCard(child('parentOf', ' done '), ['DONE'])).toBe(true);
    expect(isDoneCard(child('parentOf', 'Terminé'), ['DONE', 'terminé'])).toBe(true);
    expect(isDoneCard(child('parentOf', 'Doing'), ['DONE'])).toBe(false);
    expect(isDoneCard(child('parentOf'), ['DONE'])).toBe(false);
    expect(isDoneCard(child('parentOf', 'DONE', 'not-found'), ['DONE'])).toBe(false);
  });

  it('returns null without children', () => {
    expect(computeProgress([child('blocks', 'DONE')], ['DONE'])).toBeNull();
  });

  it('computes percent over parentOf children only', () => {
    const items = [
      child('parentOf', 'DONE'),
      child('parentOf', 'Doing'),
      child('parentOf', 'Todo'),
      child('blocks', 'DONE'),
      child('parentOf', undefined, 'not-found'),
    ];
    expect(computeProgress(items, ['DONE'])).toEqual({ done: 1, total: 3, percent: 33 });
  });
});

describe('safeTrelloUrl', () => {
  it('keeps https Trello URLs', () => {
    expect(safeTrelloUrl('https://trello.com/c/AAAAaaaa/1-x', 'AAAAaaaa')).toBe('https://trello.com/c/AAAAaaaa/1-x');
  });

  it('replaces any other URL by the canonical card URL', () => {
    expect(safeTrelloUrl('javascript:alert(1)', 'AAAAaaaa')).toBe('https://trello.com/c/AAAAaaaa');
    expect(safeTrelloUrl('https://trello.com.evil.example/c/x', 'AAAAaaaa')).toBe('https://trello.com/c/AAAAaaaa');
    expect(safeTrelloUrl('http://trello.com/c/x', 'AAAAaaaa')).toBe('https://trello.com/c/AAAAaaaa');
    expect(safeTrelloUrl(undefined, 'bad/../x')).toBe('https://trello.com/');
  });
});

describe('pendingLegacyLinks', async () => {
  const { pendingLegacyLinks } = await import('../src/trelloStorage');
  const hex = (n: string) => n.padStart(24, '0');
  const legacy = (id: string, createdAt = '2026-01-01T00:00:00.000Z', extra = {}) => ({
    id: hex(id), shortLink: 'EEEEeeee', url: 'x', relation: 'blocks' as const, createdAt, ...extra,
  });
  const listed = (id: string) => ({ link: { ...legacy(id), shortLink: '' } });
  const ids = (links: Array<{ id: string }>) => links.map((link) => link.id.replace(/^0+/, ''));

  it('keeps direct entries the backend neither lists nor deleted since', () => {
    const pending = pendingLegacyLinks(
      [
        legacy('c1'), // deleted after its creation: gone
        legacy('c2', '2026-03-01T00:00:00.000Z'), // re-created after the deletion: pending
        legacy('c3', undefined, { reciprocal: true }), // received: the other card holds it
        legacy('c4', '2099-01-01T00:00:00.000Z'), // date ahead, ignored like the backend: gone
        legacy('c5'), // never deleted: pending
        legacy('c9', '2026-03-01T00:00:00Z'), // this copy was imported then deleted: gone, despite its date
        legacy('C6'), // listed by the backend (ids compared without case): imported
        legacy('c7', undefined, { shortLink: '' }), // malformed: never imported, never pending
        { ...legacy('c8'), id: 'not-an-id' }, // malformed id
        legacy('cc'), // the card itself
        legacy('c5'), // duplicate
      ],
      {
        links: [listed('c6')],
        deletions: [
          { id: hex('c1'), deletedAt: '2026-02-01T00:00:00.000Z' },
          { id: hex('c2'), deletedAt: '2026-02-01T00:00:00.000Z' },
          { id: hex('c4'), deletedAt: '2026-02-01T00:00:00.000Z' },
          { id: hex('c9'), deletedAt: '2026-02-01T00:00:00.000Z', copies: ['2026-03-01T00:00:00.000Z'] },
        ],
      },
      hex('cc'),
    );
    expect(ids(pending)).toEqual(['c2', 'c5']);
  });
});
