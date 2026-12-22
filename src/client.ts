import { DONE_COLUMNS_NAMES, ICON_URL, POWER_UP_OPTIONS } from './config';
import { createBackendClient } from './backendClient';
import { isAuthorized, tokenSource } from './restAuth';
import { computeProgress, getRelationLabel, summarizeBadges } from './linkedCards';
import { linksSignature, readPendingLinks } from './trelloStorage';
import type { BadgeSummary, LinkedCard } from './types';
import './styles.css';

function openManager(t: { popup: (options: Record<string, unknown>) => Promise<void> }): Promise<void> {
  return t.popup({
    title: 'Linked Cards',
    url: './popup.html',
    height: 520,
  });
}

function openAuthorize(t: { popup: (options: Record<string, unknown>) => Promise<void> }): Promise<void> {
  return t.popup({
    title: 'Autoriser Linked Cards',
    url: './authorize.html',
    height: 220,
  });
}

/** Small TTL cache of promises; a failure (429 included) is kept briefly so refreshes do not hammer the backend. */
function ttlCache<T>(ttlMs: number, failureTtlMs: number, maxEntries = 500) {
  const entries = new Map<string, { expiresAt: number; value: Promise<T> }>();
  const get = (key: string, load: () => Promise<T>): Promise<T> => {
    const hit = entries.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const value = load();
    entries.set(key, { expiresAt: Date.now() + ttlMs, value });
    value.catch(() => {
      const entry = entries.get(key);
      if (entry?.value === value) entry.expiresAt = Date.now() + failureTtlMs;
    });
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
    return value;
  };
  return Object.assign(get, { invalidate: (key: string) => entries.delete(key) });
}

// Badges are refreshed often and for every card: one summary call per board every 30 s, shared by
// all the cards of the board in this iframe.
const boardSummaries = ttlCache<Record<string, BadgeSummary & { children: number }>>(30_000, 30_000);
const cardProgress = ttlCache<ReturnType<typeof computeProgress>>(60_000, 30_000);

/** Progress over the card's children: only they are read (the first 50). */
async function childrenProgress(t: any, card: string): Promise<ReturnType<typeof computeProgress>> {
  const { links } = await createBackendClient(tokenSource(t)).getLinks(card, true, 'parentOf');
  return computeProgress(links, DONE_COLUMNS_NAMES);
}

// The popup changes a revision key in the card's plugin data after each write: Trello then asks
// for the card's badges again, and a changed signature means the cached counts are stale.
const lastSignatures = new Map<string, string>();
// Counts of a card the board summary does not cover (archived, mirrored from another board).
const cardCounts = ttlCache<BadgeSummary & { children: number }>(60_000, 30_000);

const countsOf = (links: LinkedCard[]) => ({
  ...summarizeBadges(links),
  children: links.filter((link) => link.relation === 'parentOf').length,
});

/**
 * Counts from the backend, or null when it cannot be used (member not authorized, backend down):
 * then no badge, since the links older versions stored on the card are no longer kept up to date.
 */
async function badgeSummary(t: any): Promise<(BadgeSummary & { children: number }) | null> {
  const { board, card } = t.getContext() as { board?: string; card?: string };
  if (!board || !card) return null;
  const signature = await linksSignature(t).catch(() => '');
  const last = lastSignatures.get(card);
  if (last !== undefined && last !== signature) {
    boardSummaries.invalidate(board);
    cardCounts.invalidate(card);
    cardProgress.invalidate(card);
  }
  lastSignatures.set(card, signature);
  if (lastSignatures.size > 2000) lastSignatures.delete(lastSignatures.keys().next().value!);

  if (!(await isAuthorized(t).catch(() => false))) return null;
  const backend = createBackendClient(tokenSource(t));
  try {
    const counts = (await boardSummaries(board, () => backend.boardSummary(board)))[card];
    if (counts) return counts;
    // A card the board summary does not cover (archived, mirrored from another board).
    return await cardCounts(card, async () => {
      const cardLinks = await backend.getLinks(card, false);
      return countsOf([...cardLinks.links.map(({ link }) => link), ...(await readPendingLinks(t, cardLinks))]);
    });
  } catch {
    return null;
  }
}

window.TrelloPowerUp.initialize(
  {
    'authorization-status': async (t: any) => ({ authorized: await isAuthorized(t).catch(() => false) }),
    'show-authorization': (t: any) => openAuthorize(t),
    'card-buttons': async (t: any) => [
      {
        icon: ICON_URL,
        text: 'Linked Cards',
        callback: (context: any) => openManager(context),
      },
    ],
    'card-back-section': (t: any) => ({
      title: 'Linked Cards',
      icon: ICON_URL,
      content: {
        type: 'iframe',
        url: t.signUrl('./section.html'),
        height: 360,
      },
      action: {
        text: 'Gérer',
        callback: (t: any) => openManager(t),
      },
    }),
    'card-badges': async (t: any) => {
      const summary = await badgeSummary(t);
      if (!summary || summary.total === 0) return [];

      return [
        {
          text: summary.blockers > 0 ? `${summary.blockers} bloque` : `${summary.total} lien${summary.total > 1 ? 's' : ''}`,
          icon: ICON_URL,
          color: summary.blockers > 0 ? 'red' : 'blue',
        },
      ];
    },
    'card-detail-badges': async (t: any) => {
      const summary = await badgeSummary(t);
      if (!summary || summary.total === 0) return [];

      const badges: Array<Record<string, unknown>> = [
        {
          title: 'Linked Cards',
          text:
            `${summary.total} lien${summary.total > 1 ? 's' : ''}` +
            (summary.blockers > 0
              ? ` - ${summary.blockers} carte${summary.blockers > 1 ? 's' : ''} bloquante${summary.blockers > 1 ? 's' : ''}`
              : summary.blocking > 0
              ? ` - ${getRelationLabel('blocks')} ${summary.blocking}`
              : ''),
          color: summary.blockers > 0 ? 'red' : 'blue',
          callback: (context: any) => openManager(context),
        },
      ];

      const { card } = t.getContext() as { card?: string };
      if (summary.children > 0 && card && (await isAuthorized(t).catch(() => false))) {
        try {
          const progress = await cardProgress(card, () => childrenProgress(t, card));
          if (progress) {
            badges.push({
              title: 'Avancement',
              text: `${progress.percent} % (${progress.done}/${progress.total})`,
              color: progress.percent === 100 ? 'green' : 'blue',
            });
          }
        } catch {
          // Backend indisponible ou membre non autorisé : on n'affiche simplement pas l'avancement.
        }
      }

      return badges;
    },
  },
  POWER_UP_OPTIONS,
);
