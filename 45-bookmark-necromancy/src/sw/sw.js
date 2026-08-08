/**
 * Bookmark Necromancy — service worker entry.
 * Static top-level listeners only. No globals. No timers.
 *
 * THIS EXTENSION NEVER WRITES. Chrome's `bookmarks` permission is read-and-change
 * and there is no read-only variant, so the warning is unavoidable — but no write
 * API is ever called. verify.mjs check 14 enforces it, and the listing says so.
 *
 * A bookmark tree is one of the most revealing datasets a person owns: health
 * searches, job hunts, legal problems, finances, politics — all timestamped, in one
 * file. Nothing is uploaded. Any cloud call sends TITLES ONLY, never URLs.
 */
import { onAction, onInstalled, handlers } from './excavate.js';
chrome.runtime.onInstalled.addListener(onInstalled);
chrome.action.onClicked.addListener(onAction);
chrome.runtime.onMessage.addListener(handlers);
