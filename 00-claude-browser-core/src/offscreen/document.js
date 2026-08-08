/** The offscreen document. chrome.runtime is the ONLY extension API available here.
 *
 *  Everything that needs a DOM, a real IndexedDB, or an object worth keeping
 *  alive across a service-worker death lives behind this listener. Replies sent
 *  from here also reset the worker's idle timer, which is the sanctioned
 *  keepalive — see offscreen/host.js.
 */
import { createListener } from '../msg.js';
import { dbHandler } from '../store/db.js';
import { mdHandler } from '../capture/markdown.js';
import { localHandler, destroyLocalSessions } from '../route/local.js';

/** Read by store/db.js and route/local.js to refuse a call that would message
 *  this document from inside this document. Set before any handler can run. */
globalThis.__CBC_OFFSCREEN__ = true;

chrome.runtime.onMessage.addListener(createListener({
  'db.query': dbHandler,
  'md.convert': mdHandler,
  'local.run': localHandler
}));

// Language-model sessions are the one thing here worth releasing deliberately.
globalThis.addEventListener('unload', destroyLocalSessions);
