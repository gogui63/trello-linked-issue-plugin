export const APP_NAME = 'Linked Cards';
export const APP_AUTHOR = 'Welyb';

export const BACKEND_BASE_URL = import.meta.env.VITE_BACKEND_BASE_URL || '';

/** Public API key of the Power-Up (an identifier, not a secret): required by t.getRestApi(). */
export const TRELLO_API_KEY: string = import.meta.env.VITE_TRELLO_API_KEY || '';

/** Options shared by TrelloPowerUp.initialize() and TrelloPowerUp.iframe(). */
export const POWER_UP_OPTIONS: Record<string, string> = {
  appName: APP_NAME,
  appAuthor: APP_AUTHOR,
  ...(TRELLO_API_KEY ? { appKey: TRELLO_API_KEY } : {}),
};

export const DONE_COLUMNS_NAMES: string[] = (import.meta.env.VITE_DONE_COLUMNS_NAMES || 'DONE,EN PRODUCTION')
  .split(',')
  .map((name: string) => name.trim())
  .filter(Boolean);

export const PLUGIN_DATA_KEY = 'linkedCards';
export const ICON_URL = './icon.svg';
