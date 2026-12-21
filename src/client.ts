import { DONE_COLUMNS_NAMES, ICON_URL, POWER_UP_OPTIONS } from './config';
import { createBackendClient } from './backendClient';
import { isAuthorized, tokenSource } from './restAuth';
import { computeProgress, getRelationLabel, summarizeBadges } from './linkedCards';
import { getLinks } from './trelloStorage';
import type { LinkedCard } from './types';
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

// Trello refreshes badges often and for every card of the board: keep each card's progress for a
// minute so that badges do not eat the member's backend rate limit.
const PROGRESS_TTL_MS = 60_000;
const PROGRESS_FAILURE_TTL_MS = 30_000;
const progressCache = new Map<string, { expiresAt: number; progress: Promise<ReturnType<typeof computeProgress>> }>();

function cachedProgress(t: any, childLinks: LinkedCard[]): Promise<ReturnType<typeof computeProgress>> {
  const key = childLinks.map((link) => link.id).sort().join(',');
  const hit = progressCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.progress;
  const progress = createBackendClient(tokenSource(t))
    .resolveLinkedCards(childLinks)
    .then((resolved) => computeProgress(resolved, DONE_COLUMNS_NAMES));
  progressCache.set(key, { expiresAt: Date.now() + PROGRESS_TTL_MS, progress });
  // Failures (429 included) are kept briefly too, so that refreshes do not hammer a limited backend.
  progress.catch(() => {
    const entry = progressCache.get(key);
    if (entry?.progress === progress) entry.expiresAt = Date.now() + PROGRESS_FAILURE_TTL_MS;
  });
  if (progressCache.size > 500) progressCache.delete(progressCache.keys().next().value!);
  return progress;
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
      const links = await getLinks(t).catch(() => []);
      const summary = summarizeBadges(links);
      if (summary.total === 0) return [];

      return [
        {
          text: summary.blockers > 0 ? `${summary.blockers} bloque` : `${summary.total} lien${summary.total > 1 ? 's' : ''}`,
          icon: ICON_URL,
          color: summary.blockers > 0 ? 'red' : 'blue',
        },
      ];
    },
    'card-detail-badges': async (t: any) => {
      const links = await getLinks(t).catch(() => []);
      const summary = summarizeBadges(links);
      if (summary.total === 0) return [];

      const blockingText =
        summary.blockers > 0
          ? `${summary.blockers} carte${summary.blockers > 1 ? 's' : ''} bloquante${summary.blockers > 1 ? 's' : ''}`
          : links
              .slice(0, 2)
              .map((link) => getRelationLabel(link.relation))
              .join(', ');

      const badges: Array<Record<string, unknown>> = [
        {
          title: 'Linked Cards',
          text: `${summary.total} lien${summary.total > 1 ? 's' : ''} - ${blockingText}`,
          color: summary.blockers > 0 ? 'red' : 'blue',
          callback: (context: any) => openManager(context),
        },
      ];

      const childLinks = links.filter((link) => link.relation === 'parentOf');
      if (childLinks.length > 0 && (await isAuthorized(t).catch(() => false))) {
        try {
          const progress = await cachedProgress(t, childLinks);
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
