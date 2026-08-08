/** Side panel bootstrap. chrome.sidePanel shows NO permission warning and
 *  persists across navigation. open() requires a user gesture (Chrome 116+).
 *
 *  Split by where the code runs: enablePanel/openPanel are service-worker side,
 *  mountPanel runs inside the panel document itself.
 */
import { config } from '../store/config.js';

const ROOT_ID = 'cbc-root';

/**
 * Make the panel available for a tab. Safe to call from anywhere, any time —
 * it does not open anything.
 */
export async function enablePanel({ tabId, path = 'src/panel/panel.html' } = {}) {
  if (!chrome.sidePanel?.setOptions) return;
  await chrome.sidePanel.setOptions(
    tabId ? { tabId, path, enabled: true } : { path, enabled: true }
  );
}

/**
 * Open the panel. MUST be called synchronously inside a user-gesture handler —
 * chrome.action.onClicked, a command, or a click in a page. Awaiting anything
 * before this loses the gesture and Chrome rejects the call, which is the most
 * common way this API appears broken.
 */
export async function openPanel({ tabId, windowId } = {}) {
  if (!chrome.sidePanel?.open) throw new Error('chrome.sidePanel.open is unavailable');
  return chrome.sidePanel.open(tabId ? { tabId } : { windowId });
}

/** Let the panel stay open when the user clicks the action button again. */
export async function setPanelBehavior({ openOnActionClick = true } = {}) {
  await chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: openOnActionClick });
}

/**
 * Bootstrap inside the panel document.
 *
 * Renders once immediately and again whenever the active tab changes, because a
 * side panel outlives the page it was opened over and a panel showing the last
 * page's content is worse than a panel showing nothing.
 *
 * @param {{render:(root:HTMLElement, ctx:{tabId:number|null}) => any,
 *          tabId?:number, watchTabs?:boolean}} opts
 * @returns {Promise<{root:HTMLElement, refresh:() => Promise<void>, dispose:() => void}>}
 */
export async function mountPanel({ render, tabId = null, watchTabs = true }) {
  if (typeof document === 'undefined') {
    throw new Error('mountPanel() runs inside the panel document');
  }
  if (typeof render !== 'function') throw new TypeError('mountPanel({ render }) is required');

  let root = document.getElementById(ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = ROOT_ID;
    document.body.appendChild(root);
  }

  const theme = await config.get('panel.theme', 'system');
  document.documentElement.dataset.cbcTheme = theme;

  let current = tabId;
  const refresh = async () => { await render(root, { tabId: current }); };

  const onActivated = async ({ tabId: next }) => { current = next; await refresh(); };
  const onUpdated = async (changed, info) => {
    if (changed === current && info.status === 'complete') await refresh();
  };

  if (watchTabs && chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated?.addListener(onUpdated);
  }

  await refresh();

  return {
    root,
    refresh,
    dispose() {
      chrome.tabs?.onActivated?.removeListener(onActivated);
      chrome.tabs?.onUpdated?.removeListener(onUpdated);
      root.replaceChildren();
    }
  };
}
