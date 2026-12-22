import { DONE_COLUMNS_NAMES, POWER_UP_OPTIONS } from './config';
import { renderAuthorizePrompt } from './authPrompt';
import { createBackendClient } from './backendClient';
import { clear, formatDate, qs } from './dom';
import { isAuthorized, tokenSource } from './restAuth';
import { computeProgress, getRelationGroup, getRelationLabel, isDoneCard, safeTrelloUrl } from './linkedCards';
import { getCurrentContext, readPendingLinks } from './trelloStorage';
import type { CardLinks, ResolvedLinkedCard } from './types';
import './styles.css';

const t = window.TrelloPowerUp.iframe(POWER_UP_OPTIONS);
const backend = createBackendClient(tokenSource(t));

function statusText(item: ResolvedLinkedCard): string {
  if (item.error === 'unauthorized') return 'Autorisation requise';
  if (item.error === 'forbidden') return 'Accès refusé';
  if (item.error === 'not-found') return 'Carte introuvable';
  if (item.error === 'pending') return "En attente d'import";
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

  // A card the member cannot read comes without shortLink: a plain label, no link.
  const reachable = Boolean(item.card || item.link.shortLink);
  const title = document.createElement(reachable ? 'a' : 'span');
  title.className = 'linked-title';
  if (title instanceof HTMLAnchorElement) {
    title.href = safeTrelloUrl(item.card?.url || item.link.url, item.link.shortLink);
    title.target = '_blank';
    title.rel = 'noreferrer';
  }
  title.textContent = item.card?.name || item.link.shortLink || 'Carte inaccessible';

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

// Render token: annule les renders concurrents (Trello peut invoquer t.render plusieurs fois
// en parallèle, et la mise à jour du cache via t.set() en déclenche un supplémentaire).
let renderToken = 0;

async function showAuthorizePrompt(status: HTMLElement, groups: HTMLElement): Promise<void> {
  status.textContent = '';
  renderAuthorizePrompt(groups, t, () => render());
  await t.sizeTo('#linked-section');
}

function backendErrorText(msg: string): string {
  if (msg === 'missing-backend-url') return 'Backend non configuré. Impossible de rafraîchir les cartes liées.';
  if (msg === 'forbidden-workspace') return 'Linked Cards est réservé aux membres du workspace Trello Welyb.';
  if (msg === 'misconfigured') return 'Linked Cards est mal configuré (clé API Trello refusée par le backend). Prévenez l’équipe DevOps.';
  return 'Impossible de rafraîchir les cartes liées depuis le backend.';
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
  if (!cardId) {
    status.textContent = 'Carte introuvable.';
    await t.sizeTo('#linked-section');
    return;
  }

  // The backend is the source of truth: it also imports links older plugin versions only stored
  // in this card's pluginData.
  let cardLinks: CardLinks;
  try {
    cardLinks = await backend.getLinks(cardId, true);
  } catch (error) {
    if (myToken !== renderToken) return;
    const msg = error instanceof Error ? error.message : '';
    if (msg === 'unauthorized') {
      await showAuthorizePrompt(status, groups);
      return;
    }
    status.textContent = backendErrorText(msg);
    await t.sizeTo('#linked-section');
    return;
  }

  if (myToken !== renderToken) return;

  const pending = await readPendingLinks(t, cardLinks);
  if (myToken !== renderToken) return;
  const resolved: ResolvedLinkedCard[] = [
    ...cardLinks.links,
    ...pending.map((link) => ({ link, error: 'pending' as const })),
  ];

  if (resolved.length === 0) {
    status.textContent = 'Aucune carte liée pour le moment.';
    await t.sizeTo('#linked-section');
    return;
  }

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
