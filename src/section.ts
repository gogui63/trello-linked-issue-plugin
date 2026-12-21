import { DONE_COLUMNS_NAMES, POWER_UP_OPTIONS } from './config';
import { renderAuthorizePrompt } from './authPrompt';
import { createBackendClient } from './backendClient';
import { clear, formatDate, qs } from './dom';
import { isAuthorized, tokenSource } from './restAuth';
import { computeProgress, createReciprocalLink, getRelationGroup, getRelationLabel, isDoneCard, safeTrelloUrl } from './linkedCards';
import { getCurrentCardIdentity, getCurrentContext, getLinks, setLinks } from './trelloStorage';
import type { LinkedCard, ResolvedLinkedCard } from './types';
import './styles.css';

const t = window.TrelloPowerUp.iframe(POWER_UP_OPTIONS);
const backend = createBackendClient(tokenSource(t));

function statusText(item: ResolvedLinkedCard): string {
  if (item.error === 'unauthorized') return 'Autorisation requise';
  if (item.error === 'forbidden') return 'Accès refusé';
  if (item.error === 'not-found') return 'Carte introuvable';
  if (item.error) return 'État indisponible';
  if (item.card?.closed) return 'Archivée';
  if (item.card?.due) {
    return item.card.dueComplete ? `Échéance terminée ${formatDate(item.card.due)}` : `Échéance ${formatDate(item.card.due)}`;
  }
  return item.listName || 'Carte active';
}

function createCardRow(item: ResolvedLinkedCard): HTMLElement {
  const row = document.createElement('article');
  row.className = `linked-row ${item.error ? 'is-error' : ''}`;
  if (item.link.relation === 'parentOf' && isDoneCard(item, DONE_COLUMNS_NAMES)) {
    row.classList.add('is-done');
  }

  const relation = document.createElement('span');
  relation.className = 'relation-chip';
  relation.textContent = getRelationLabel(item.link.relation);

  const content = document.createElement('div');
  content.className = 'linked-main';

  const title = document.createElement('a');
  title.className = 'linked-title';
  title.href = safeTrelloUrl(item.card?.url || item.link.url, item.link.shortLink);
  title.target = '_blank';
  title.rel = 'noreferrer';
  title.textContent = item.card?.name || item.link.shortLink;

  const meta = document.createElement('div');
  meta.className = 'linked-meta';
  meta.textContent = [item.boardName, statusText(item)].filter(Boolean).join(' - ');

  const labels = document.createElement('div');
  labels.className = 'label-strip';
  (item.card?.labels || []).slice(0, 4).forEach((label) => {
    const badge = document.createElement('span');
    badge.className = `label-dot label-${label.color || 'none'}`;
    badge.title = label.name || label.color || 'label';
    labels.appendChild(badge);
  });

  content.append(title, meta, labels);
  row.append(relation, content);
  return row;
}

const HEAL_INTERVAL_MS = 10 * 60_000;
const lastFullHeal = new Map<string, number>();

function shouldFullHeal(cardId: string): boolean {
  const last = lastFullHeal.get(cardId) ?? Number(safeSessionGet(`linked-cards-heal-${cardId}`) ?? 0);
  return Date.now() - last >= HEAL_INTERVAL_MS;
}

function markFullHeal(cardId: string): void {
  const now = Date.now();
  lastFullHeal.set(cardId, now);
  try {
    sessionStorage.setItem(`linked-cards-heal-${cardId}`, String(now));
  } catch {
    // Storage may be blocked in a third-party iframe: the in-memory map still throttles this iframe.
  }
}

function safeSessionGet(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

// Render token: annule les renders concurrents (Trello peut invoquer t.render plusieurs fois
// en parallèle, et le lazy-sync via t.set() en déclenche un supplémentaire).
let renderToken = 0;

async function showAuthorizePrompt(status: HTMLElement, groups: HTMLElement): Promise<void> {
  status.textContent = '';
  renderAuthorizePrompt(groups, t, () => render());
  await t.sizeTo('#linked-section');
}

async function render(): Promise<void> {
  const myToken = ++renderToken;

  const status = qs<HTMLDivElement>('#section-status');
  const groups = qs<HTMLDivElement>('#linked-groups');
  status.textContent = 'Chargement des cartes liées...';
  groups.hidden = true;
  clear(groups);

  if (!(await isAuthorized(t).catch(() => false))) {
    if (myToken === renderToken) await showAuthorizePrompt(status, groups);
    return;
  }

  const { cardId } = await getCurrentContext(t);

  let localLinks: LinkedCard[];
  let dbLinksResult: LinkedCard[] | null;
  try {
    [localLinks, dbLinksResult] = await Promise.all([
      getLinks(t),
      cardId ? backend.fetchReciprocalLinks(cardId) : Promise.resolve<LinkedCard[]>([]),
    ]);
  } catch (error) {
    if (myToken !== renderToken) return;
    if (error instanceof Error && error.message === 'unauthorized') {
      await showAuthorizePrompt(status, groups);
      return;
    }
    throw error;
  }

  if (myToken !== renderToken) return;

  // dbLinksResult === null means the backend was unreachable; don't mutate local state in that case.
  const backendReachable = dbLinksResult !== null;
  const dbLinks = dbLinksResult ?? [];

  // Received-reciprocal links (reciprocal === true) are fully owned by the DB: always replace them
  // with the current DB version. This handles both stale cleanup (source removed the link) and
  // relation corrections (DB now has isBlockedBy but local still has the old wrong relation).
  // Direct outbound links the user added (reciprocal !== true) are always kept and take precedence
  // over any DB entry for the same card.
  const directLocalLinks = backendReachable
    ? localLinks.filter((l) => l.reciprocal !== true)
    : localLinks;

  const directLocalIds = new Set(directLocalLinks.map((l) => l.id));
  const newFromDb = dbLinks.filter((l) => !directLocalIds.has(l.id));
  const mergedLinks = [...directLocalLinks, ...newFromDb];

  // Lazy-sync : écrit dans pluginData pour que les badges voient les liens réciproques.
  // Only write if something actually changed (and backend was reachable so the merge is trustworthy).
  if (backendReachable && (newFromDb.length > 0 || directLocalLinks.length !== localLinks.length)) {
    setLinks(t, mergedLinks).catch(() => undefined);
  }

  // Self-heal: re-push every direct outbound link to the DB (idempotent upsert). This retries failed
  // writes (reciprocal === false) and restores rows lost on the backend. It runs at most once per card
  // every 10 minutes, whatever its outcome: a target that is gone or unreadable fails every time and
  // must not turn each render into a burst of requests against the per-token rate limit.
  const linksToPush = cardId && shouldFullHeal(cardId) ? directLocalLinks : [];
  if (backendReachable && linksToPush.length > 0) {
    const currentCard = await getCurrentCardIdentity(t);
    if (myToken !== renderToken) return;
    if (cardId) markFullHeal(cardId);
    const pushResults = await Promise.all(
      linksToPush.map(async (link) => {
        const reciprocal = createReciprocalLink(link, currentCard);
        const ok = await backend.writeReciprocalLink(link.id, reciprocal).catch(() => false);
        return ok ? link.id : null;
      }),
    );
    const pushedIds = new Set(pushResults.filter((id): id is string => id !== null));
    const needsFlagClear = localLinks.some((l) => l.reciprocal === false && pushedIds.has(l.id));
    if (needsFlagClear) {
      const updatedLinks = localLinks.map((l) =>
        l.reciprocal === false && pushedIds.has(l.id) ? ({ ...l, reciprocal: undefined } as LinkedCard) : l,
      );
      setLinks(t, updatedLinks).catch(() => undefined);
    }
  }

  if (mergedLinks.length === 0) {
    status.textContent = 'Aucune carte liée pour le moment.';
    await t.sizeTo('#linked-section');
    return;
  }

  let resolved: ResolvedLinkedCard[];
  try {
    resolved = await backend.resolveLinkedCards(mergedLinks);
  } catch (error) {
    if (myToken !== renderToken) return;
    if (error instanceof Error && error.message === 'unauthorized') {
      await showAuthorizePrompt(status, groups);
      return;
    }
    const msg = error instanceof Error ? error.message : '';
    status.textContent =
      msg === 'missing-backend-url'
        ? 'Backend non configuré. Impossible de rafraîchir les cartes liées.'
        : msg === 'forbidden-workspace'
        ? 'Linked Cards est réservé aux membres du workspace Trello Welyb.'
        : msg === 'misconfigured'
        ? 'Linked Cards est mal configuré (clé API Trello refusée par le backend). Prévenez l’équipe DevOps.'
        : 'Impossible de rafraîchir les cartes liées depuis le backend.';
    await t.sizeTo('#linked-section');
    return;
  }

  if (myToken !== renderToken) return;

  const byGroup = new Map<string, ResolvedLinkedCard[]>();
  resolved.forEach((item) => {
    const group = getRelationGroup(item.link.relation);
    byGroup.set(group, [...(byGroup.get(group) || []), item]);
  });

  for (const [groupName, items] of byGroup) {
    const group = document.createElement('section');
    group.className = 'relation-group';
    const heading = document.createElement('h3');
    heading.textContent = groupName;
    group.appendChild(heading);
    const progress = computeProgress(items, DONE_COLUMNS_NAMES);
    if (progress) {
      const wrapper = document.createElement('div');
      wrapper.className = 'progress';
      const bar = document.createElement('div');
      bar.className = 'progress-bar';
      const fill = document.createElement('div');
      fill.className = 'progress-fill';
      fill.style.width = `${progress.percent}%`;
      bar.appendChild(fill);
      const text = document.createElement('span');
      text.className = 'progress-text';
      text.textContent = `${progress.done}/${progress.total} - ${progress.percent} %`;
      wrapper.append(bar, text);
      group.appendChild(wrapper);
    }
    const isDone = (item: ResolvedLinkedCard) =>
      item.link.relation === 'parentOf' && isDoneCard(item, DONE_COLUMNS_NAMES);
    // Tri stable : les cartes terminées passent en fin de groupe.
    [...items]
      .sort((a, b) => Number(isDone(a)) - Number(isDone(b)))
      .forEach((item) => group.appendChild(createCardRow(item)));
    groups.appendChild(group);
  }

  status.textContent = '';
  groups.hidden = false;
  await t.sizeTo('#linked-section');
}

t.render(render);
