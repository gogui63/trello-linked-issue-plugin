import { POWER_UP_OPTIONS } from './config';
import { renderAuthorizePrompt } from './authPrompt';
import { createBackendClient } from './backendClient';
import { clear, qs } from './dom';
import { isAuthorized, tokenSource } from './restAuth';
import { RELATIONS, getRelationLabel, parseCardIdentifier } from './linkedCards';
import { getCurrentCardIdentity, readPendingLinks, touchLinks } from './trelloStorage';
import type { CardLinks, RelationKey, TrelloCardSummary } from './types';
import './styles.css';

const t = window.TrelloPowerUp.iframe(POWER_UP_OPTIONS);
const backend = createBackendClient(tokenSource(t));

const MISCONFIGURED = 'Linked Cards est mal configuré (clé API Trello refusée par le backend). Prévenez l’équipe DevOps.';

function errorText(error: unknown, action: string): string {
  const msg = error instanceof Error ? error.message : '';
  if (msg === 'unauthorized') return 'Autorisation Trello expirée : fermez puis rouvrez cette fenêtre pour autoriser Linked Cards.';
  if (msg === 'misconfigured') return MISCONFIGURED;
  if (msg === 'forbidden-workspace') return 'Linked Cards est réservé aux membres du workspace Trello Welyb.';
  if (msg === 'forbidden') return 'Carte inaccessible : elle doit être sur un tableau du workspace Welyb que vous pouvez lire.';
  if (msg === 'not-found') return "Carte introuvable. Vérifiez l'identifiant saisi.";
  if (msg === 'missing-backend-url') return 'Backend non configuré.';
  if (msg === 'self-link') return 'Une carte ne peut pas être liée à elle-même.';
  if (msg === 'invalid-body' || msg === 'invalid-relation') return 'Carte ou relation invalide.';
  return `Backend inaccessible : ${action} impossible pour le moment, réessayez plus tard.`;
}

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

/** Re-reads the links from the backend, refreshes the pluginData copy and the list. */
async function renderExistingLinks(): Promise<void> {
  const container = qs<HTMLDivElement>('#existing-links');
  clear(container);
  const { id: cardId } = await getCurrentCardIdentity(t);

  let cardLinks: CardLinks;
  try {
    cardLinks = await backend.getLinks(cardId, true);
  } catch (error) {
    const failed = document.createElement('p');
    failed.className = 'empty-state compact';
    failed.textContent = errorText(error, 'lecture des liens');
    container.appendChild(failed);
    await t.sizeTo('#popup-content');
    return;
  }
  // Links of older plugin versions not imported yet are listed too, so that they can be removed.
  const pending = await readPendingLinks(t, cardLinks);
  const links = [...cardLinks.links, ...pending.map((link) => ({ link, card: undefined }))];

  if (links.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state compact';
    empty.textContent = 'Aucun lien existant.';
    container.appendChild(empty);
    await t.sizeTo('#popup-content');
    return;
  }

  links.forEach(({ link, card }) => {
    const row = document.createElement('div');
    row.className = 'existing-row';

    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = getRelationLabel(link.relation);
    const cardName = document.createElement('span');
    cardName.textContent = card?.name ?? (link.shortLink || 'Carte inaccessible');
    text.append(title, document.createElement('br'), cardName);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger subtle';
    remove.textContent = 'Supprimer';
    remove.addEventListener('click', async () => {
      const message = qs<HTMLParagraphElement>('#form-message');
      message.textContent = '';
      remove.disabled = true;
      try {
        // One deletion removes the link for both cards.
        await backend.deleteLink(cardId, link.id);
        // Re-renders the section and the badges of both cards (a member without write access cannot).
        touchLinks(t).catch(() => undefined);
        touchLinks(t, link.id).catch(() => undefined);
      } catch (error) {
        message.textContent = errorText(error, 'suppression');
        remove.disabled = false;
        return;
      }
      await renderExistingLinks();
    });

    row.append(text, remove);
    container.appendChild(row);
  });
  await t.sizeTo('#popup-content');
}

/** Second click on "Ajouter" with the same card and relation replaces an existing relation. */
let pendingReplace: string | null = null;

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

  const relation = relationSelect.value as RelationKey;
  const { id: cardId } = await getCurrentCardIdentity(t);
  const attempt = `${parsed.shortLink}:${relation}`;
  const replace = pendingReplace === attempt;
  pendingReplace = null;

  const { outcome, link } = await backend.putLink(cardId, parsed.shortLink, relation, replace);
  if (outcome === 'conflict') {
    pendingReplace = attempt;
    message.textContent =
      `Ces cartes sont déjà liées (« ${getRelationLabel(link.link.relation)} »). ` +
      `Cliquez de nouveau sur Ajouter pour remplacer par « ${getRelationLabel(relation)} ».`;
    return;
  }

  input.value = '';
  if (outcome !== 'unchanged') {
    touchLinks(t).catch(() => undefined);
    touchLinks(t, link.link.id).catch(() => undefined);
  }
  message.textContent =
    outcome === 'created' ? 'Lien ajouté sur les deux cartes.' : outcome === 'replaced' ? 'Relation remplacée.' : 'Ce lien existait déjà.';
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

  const addButton = qs<HTMLButtonElement>('#add-link');
  addButton.addEventListener('click', () => {
    // One request at a time: a double click must not send two writes.
    addButton.disabled = true;
    addLink()
      .catch((error) => {
        qs<HTMLParagraphElement>('#form-message').textContent = errorText(error, 'ajout du lien');
      })
      .finally(() => {
        addButton.disabled = false;
      });
  });
  await renderExistingLinks();
});
