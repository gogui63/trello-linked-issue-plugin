import { POWER_UP_OPTIONS } from './config';
import { qs } from './dom';
import { authorize, isAuthorized, isRestApiConfigured } from './restAuth';
import './styles.css';

const t = window.TrelloPowerUp.iframe(POWER_UP_OPTIONS);

t.render(async () => {
  const button = qs<HTMLButtonElement>('#authorize');
  const message = qs<HTMLParagraphElement>('#authorize-message');

  if (!isRestApiConfigured()) {
    button.hidden = true;
    message.textContent = "Clé API Trello absente de ce build du plugin : l'autorisation est impossible.";
    return t.sizeTo('#authorize-content');
  }

  // A stored token may have been revoked since: keep the button available to authorize again.
  if (await isAuthorized(t).catch(() => false)) {
    message.textContent = 'Linked Cards est déjà autorisé. Vous pouvez renouveler l’autorisation si elle a été révoquée.';
    button.textContent = 'Autoriser à nouveau';
  }

  button.onclick = () => {
    button.disabled = true;
    message.textContent = '';
    // Called synchronously from the click so the consent window is not blocked. A successful
    // authorization replaces the stored token; a cancelled one leaves the current token in place.
    authorize(t)
      .then(() => t.closePopup())
      .catch(() => {
        message.textContent = "L'autorisation n'a pas abouti. Réessayez.";
      })
      .finally(() => {
        button.disabled = false;
      });
  };

  return t.sizeTo('#authorize-content');
});
