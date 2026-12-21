import { POWER_UP_OPTIONS } from './config';
import { renderAuthorizePrompt } from './authPrompt';
import { createBackendClient } from './backendClient';
import { clear, qs } from './dom';
import { isAuthorized, tokenSource } from './restAuth';
import {
  RELATIONS,
  addOrReplaceLink,
  createReciprocalLink,
  getRelationLabel,
  parseCardIdentifier,
  pluginDataSize,
  removeLink,
} from './linkedCards';
import {
  getCurrentCardIdentity,
  getLinks,
  setLinks,
} from './trelloStorage';
import type { LinkedCard, RelationKey, TrelloCardSummary } from './types';
import './styles.css';

const t = window.TrelloPowerUp.iframe(POWER_UP_OPTIONS);
const backend = createBackendClient(tokenSource(t));

function renderRelations(): void {
  const select = qs<HTMLSelectElement>('#relation');
  clear(select);
  RELATIONS.forEach((relation) => {
    const option = document.createElement('option');
    option.value = relation.key;
    option.textContent = relation.label;
    select.appendChild(option);
  });
}

async function renderExistingLinks(): Promise<void> {
  const container = qs<HTMLDivElement>('#existing-links');
  clear(container);
  const links = await getLinks(t);
  if (links.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state compact';
    empty.textContent = 'Aucun lien existant.';
    container.appendChild(empty);
    await t.sizeTo('#popup-content');
    return;
  }

  const resolved = await backend.resolveLinkedCards(links).catch(() => []);
  const namesById = new Map<string, string>();
  resolved.forEach((item) => {
    if (item.card?.name) namesById.set(item.link.id, item.card.name);
  });

  links.forEach((link) => {
    const row = document.createElement('div');
    row.className = 'existing-row';

    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = getRelationLabel(link.relation);
    const cardName = document.createElement('span');
    cardName.textContent = namesById.get(link.id) ?? link.shortLink;
    text.append(title, document.createElement('br'), cardName);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger subtle';
    remove.textContent = 'Supprimer';
    remove.addEventListener('click', async () => {
      const message = qs<HTMLParagraphElement>('#form-message');
      message.textContent = '';
      const failure = await removeOnBackend(link);
      // Keep the link when the backend could not delete it, so the member can retry from here:
      // a received link (reciprocal: true) would come back anyway, and a direct one removed only
      // locally would leave its inverse on the other card with nothing left to click. Only a
      // definitive refusal on a direct link lets the local removal go ahead.
      if (failure && (link.reciprocal === true || failure.kind !== 'forbidden')) {
        message.textContent = failure.message;
        return;
      }
      const currentLinks = await getLinks(t);
      await setLinks(t, removeLink(currentLinks, link.id));
      if (failure) {
        message.textContent = `Lien supprimé sur cette carte, mais la carte liée le garde encore. ${failure.message}`;
      }
      await renderExistingLinks();
    });

    row.append(text, remove);
    container.appendChild(row);
  });
  await t.sizeTo('#popup-content');
}

async function tryWriteReciprocal(targetId: string, reciprocal: LinkedCard): Promise<boolean> {
  return backend.writeReciprocalLink(targetId, reciprocal);
}

/** Returns why the backend kept the link, or null once it no longer holds it. */
async function removeOnBackend(
  link: LinkedCard,
): Promise<{ kind: 'unauthorized' | 'forbidden' | 'unavailable'; message: string } | null> {
  try {
    const currentCard = await getCurrentCardIdentity(t);
    await backend.removeReciprocalLink(link.id, currentCard.id);
    return null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : '';
    if (msg === 'not-found') return null;
    if (msg === 'unauthorized') {
      return {
        kind: 'unauthorized',
        message: 'Autorisation Trello expirée : fermez puis rouvrez cette fenêtre pour autoriser Linked Cards.',
      };
    }
    if (msg === 'misconfigured') return { kind: 'unavailable', message: 'Linked Cards est mal configuré (clé API Trello refusée par le backend). Prévenez l’équipe DevOps.' };
    if (msg === 'forbidden-workspace') {
      return { kind: 'unavailable', message: 'Linked Cards est réservé aux membres du workspace Trello Welyb.' };
    }
    if (msg === 'forbidden') {
      return { kind: 'forbidden', message: 'Suppression refusée par le backend : carte inaccessible avec votre compte Trello.' };
    }
    return { kind: 'unavailable', message: 'Backend inaccessible : le lien est conservé, réessayez plus tard.' };
  }
}

async function addLink(): Promise<void> {
  const message = qs<HTMLParagraphElement>('#form-message');
  const input = qs<HTMLInputElement>('#card-url');
  const relationSelect = qs<HTMLSelectElement>('#relation');
  message.textContent = '';

  const parsed = parseCardIdentifier(input.value);
  if (!parsed) {
    message.textContent = 'Saisissez une URL Trello valide ou un identifiant court.';
    return;
  }

  const currentCard = await getCurrentCardIdentity(t);
  const targetCard = await backend.findCardByShortLink(parsed.shortLink);
  if (targetCard.id === currentCard.id) {
    message.textContent = 'Une carte ne peut pas être liée à elle-même.';
    return;
  }

  const member = await t.member('fullName').catch(() => ({ fullName: undefined }));
  const link: LinkedCard = {
    id: targetCard.id,
    shortLink: targetCard.shortLink || parsed.shortLink,
    url: targetCard.url || targetCard.shortUrl || parsed.url || `https://trello.com/c/${parsed.shortLink}`,
    relation: relationSelect.value as RelationKey,
    createdAt: new Date().toISOString(),
    createdBy: typeof member.fullName === 'string' ? member.fullName : undefined,
  };

  const currentLinks = await getLinks(t);
  const nextLinks = addOrReplaceLink(currentLinks, link);
  if (pluginDataSize(nextLinks) > 3900) {
    message.textContent = 'Trop de liens sur cette carte pour le stockage Trello.';
    return;
  }

  const reciprocal = createReciprocalLink(link, currentCard);
  const reciprocalWritten = await tryWriteReciprocal(targetCard.id, reciprocal);
  // Don't mark the link as reciprocal:true — that flag is reserved for links received FROM other cards
  // via lazy-sync in section.ts. Only flag failed writes (reciprocal:false) for later retry.
  const storedLink: LinkedCard = reciprocalWritten ? link : { ...link, reciprocal: false };
  await setLinks(t, addOrReplaceLink(currentLinks, storedLink));

  input.value = '';
  message.textContent = reciprocalWritten
    ? 'Lien ajouté sur les deux cartes.'
    : "Lien ajouté ici. Le lien réciproque n'a pas pu être écrit.";
  await renderExistingLinks();
}

function setupAutocomplete(input: HTMLInputElement, suggestionsEl: HTMLDivElement): void {
  function hideSuggestions(): void {
    suggestionsEl.hidden = true;
    clear(suggestionsEl);
  }

  function showSuggestions(cards: TrelloCardSummary[]): void {
    clear(suggestionsEl);
    if (cards.length === 0) {
      hideSuggestions();
      return;
    }
    cards.forEach((card) => {
      const item = document.createElement('div');
      item.className = 'suggestion-item';
      const name = document.createElement('div');
      name.className = 'suggestion-name';
      name.textContent = card.name;
      const meta = document.createElement('div');
      meta.className = 'suggestion-meta';
      meta.textContent = card.shortLink ?? '';
      item.append(name, meta);
      item.addEventListener('mousedown', (e) => {
        e.preventDefault(); // empêche blur de se déclencher avant le clic
        input.value = card.shortLink ?? '';
        hideSuggestions();
      });
      suggestionsEl.appendChild(item);
    });
    suggestionsEl.hidden = false;
    t.sizeTo('#popup-content').catch(() => undefined);
  }

  let searchTimeout: ReturnType<typeof setTimeout> | null = null;

  input.addEventListener('input', () => {
    if (searchTimeout) clearTimeout(searchTimeout);
    const value = input.value.trim();
    if (!value || value.includes('trello.com/c/') || value.length < 2) {
      hideSuggestions();
      return;
    }
    searchTimeout = setTimeout(() => {
      backend.searchCards(value)
        .then(showSuggestions)
        .catch(hideSuggestions);
    }, 300);
  });

  input.addEventListener('blur', () => {
    setTimeout(hideSuggestions, 150);
  });
}

// The form is wired once: Trello may call t.render again (any data change), which must not
// duplicate listeners, nor look for form elements the authorize prompt has replaced.
let formReady = false;
let promptShown = false;

t.render(async () => {
  if (promptShown) {
    // Reloading while the consent window is open would lose the pending authorization: only reload
    // once the member is actually authorized.
    if (await isAuthorized(t).catch(() => false)) window.location.reload();
    return;
  }
  if (!(await isAuthorized(t).catch(() => false))) {
    promptShown = true;
    renderAuthorizePrompt(qs<HTMLElement>('#popup-content'), t, () => window.location.reload());
    await t.sizeTo('#popup-content');
    return;
  }
  if (formReady) {
    await renderExistingLinks();
    return;
  }
  formReady = true;

  renderRelations();

  const input = qs<HTMLInputElement>('#card-url');
  const suggestionsEl = qs<HTMLDivElement>('#card-suggestions');
  setupAutocomplete(input, suggestionsEl);

  qs<HTMLButtonElement>('#add-link').addEventListener('click', () => {
    addLink().catch((error) => {
      const msg = error instanceof Error ? error.message : '';
      qs<HTMLParagraphElement>('#form-message').textContent =
        msg === 'not-found'
          ? "Carte introuvable. Vérifiez l'identifiant saisi."
          : msg === 'forbidden-workspace'
          ? 'Linked Cards est réservé aux membres du workspace Trello Welyb.'
          : msg === 'misconfigured'
          ? 'Linked Cards est mal configuré (clé API Trello refusée par le backend). Prévenez l’équipe DevOps.'
          : msg === 'forbidden'
          ? "Carte inaccessible : elle doit être sur un tableau du workspace Welyb que vous pouvez lire."
          : msg === 'unauthorized'
          ? 'Autorisation Trello expirée : fermez puis rouvrez cette fenêtre pour autoriser Linked Cards.'
          : msg === 'missing-backend-url'
          ? 'Backend non configuré dans ce plugin.'
          : msg === 'network'
          ? 'Backend inaccessible. Réessayez plus tard.'
          : "Impossible d'ajouter ce lien.";
    });
  });
  await renderExistingLinks();
});
