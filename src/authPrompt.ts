import { clear } from './dom';
import { authorize, isRestApiConfigured } from './restAuth';
import type { TrelloRestApi } from './types';

/**
 * Replaces `container` with an explanation and an "Autoriser" button.
 * `onAuthorized` runs once the member has granted the read-only token.
 */
export function renderAuthorizePrompt(
  container: HTMLElement,
  t: { getRestApi: () => TrelloRestApi },
  onAuthorized: () => void | Promise<void>,
): void {
  clear(container);
  container.hidden = false;

  const text = document.createElement('p');
  text.className = 'empty-state compact';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'primary';
  button.textContent = 'Autoriser Linked Cards';

  if (!isRestApiConfigured()) {
    text.textContent = "Clé API Trello absente de ce build du plugin : l'autorisation est impossible.";
    container.append(text);
    return;
  }

  text.textContent =
    "Linked Cards a besoin de votre autorisation Trello (lecture seule, 30 jours) pour afficher et gérer les liens.";
  const message = document.createElement('p');
  message.className = 'form-message';
  message.setAttribute('role', 'status');

  button.addEventListener('click', () => {
    button.disabled = true;
    message.textContent = '';
    authorize(t)
      .then(() => onAuthorized())
      .catch(() => {
        message.textContent = "L'autorisation n'a pas abouti. Réessayez.";
      })
      .finally(() => {
        button.disabled = false;
      });
  });

  container.append(text, button, message);
}
