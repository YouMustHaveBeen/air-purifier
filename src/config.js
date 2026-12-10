// API ID, hash and the chat title come from the local .env file at build time and are never committed.
export const API_ID = Number(import.meta.env.VITE_TG_API_ID);
export const API_HASH = import.meta.env.VITE_TG_API_HASH;
// The chat is found by this title (VITE_CHAT_TITLE in .env), ignoring letter case; the window shows its title from Telegram.
export const CHAT_TITLE = import.meta.env.VITE_CHAT_TITLE || '';
// Title of the private channel that keeps notes and the hidden-users list (VITE_DATA_CHANNEL in .env).
export const DATA_CHANNEL = import.meta.env.VITE_DATA_CHANNEL || 'Air purifier';
export const CHAT_KEY = CHAT_TITLE.trim().toLowerCase();
// Telegram Premium lets one user put up to 3 reactions on a message.
export const MAX_MY_REACTIONS = 3;
