/**
 * Smart Translator - Weiterklicken auf derselben Website
 *
 * Merkt sich je Tab, ob seine Website gerade übersetzt wird, damit die nächste Seite von selbst weitergeht. Der Merker
 * lebt nur bis zum Schließen des Browsers und gilt nie für eine andere Website.
 */

const Follow = {
  _key: (tabId) => `follow:${tabId}`,

  async set(tab, follow) {
    if (!tab) return;
    if (follow) await chrome.storage.session.set({ [this._key(tab.id)]: { origin: new URL(tab.url).origin, ...follow } });
    else await chrome.storage.session.remove(this._key(tab.id));
  },

  /** @returns {Promise<{ translate: boolean } | null>} */
  async get(tab) {
    if (!tab?.url) return null;
    const kept = await chrome.storage.session.get(this._key(tab.id));
    const follow = kept[this._key(tab.id)];
    return follow && follow.origin === new URL(tab.url).origin ? follow : null;
  },

  listen() {
    chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(this._key(tabId)));
    // Ein Verweis in einen neuen Tab nimmt den Merker mit
    chrome.tabs.onCreated.addListener(async (tab) => {
      if (!tab.openerTabId) return;
      const kept = await chrome.storage.session.get(this._key(tab.openerTabId));
      const follow = kept[this._key(tab.openerTabId)];
      if (follow) await chrome.storage.session.set({ [this._key(tab.id)]: follow });
    });
  }
};
