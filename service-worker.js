importScripts(
  'shared/providers.js',
  'shared/storage.js',
  'background/prompts.js',
  'background/providers/chat-provider.js',
  'background/providers/libre-translate.js',
  'background/providers/lm-studio.js',
  'background/providers/leitstelle.js',
  'background/translator-service.js',
  'background/browser-translator.js',
  'background/page-port.js',
  'background/follow.js'
);

// Chat-Anbieter je Weg (Leitstelle ist Vorgabe, LM Studio die Alternative ohne Leitstelle)
const CHAT_PROVIDERS = {
  leitstelle: LeitstelleProvider,
  lmstudio: LMStudioProvider
};

// Bis zu so vielen Wörtern gilt eine Auswahl als Begriff und bekommt Alternativen
const PHRASE_WORDS = 4;
const MEMORY_CALLS = ['stats', 'sites', 'sources', 'texts', 'preview', 'remove'];

/** Einstellungen des gewählten Wegs; apiType ist immer gesetzt (Vorgabe Leitstelle) */
async function loadProviderSettings(extraKeys = []) {
  const settings = await chrome.storage.sync.get([
    'apiType', 'serviceUrl', 'apiKey',
    'leitstelleUrl', 'leitstelleModel',
    'lmStudioUrl', 'lmStudioModel', 'lmStudioTemperature',
    'lmStudioMaxTokens', 'lmStudioContext', 'lmStudioCustomPrompt',
    ...extraKeys
  ]);
  settings.apiType = SWT.Providers.current(settings.apiType);
  return settings;
}

function addTokenUsage(usage) { return translatorBackground.updateTokenStats(usage); }

/** Zählt Texte aus dem Speicher und neu übersetzte; nacheinander, sonst gingen gleichzeitige Zählungen verloren */
let counting = Promise.resolve();
function countTexts({ cached = 0, fresh = 0 }) {
  if (!cached && !fresh) return;
  counting = counting.then(async () => {
    const stats = await translatorBackground.getTokenStats();
    await chrome.storage.local.set({ tokenStats: { ...stats, cachedTexts: (stats.cachedTexts || 0) + cached, freshTexts: (stats.freshTexts || 0) + fresh } });
  }).catch(() => {});
}

// ==========================================================================
// TRANSLATOR BACKGROUND
// ==========================================================================

class TranslatorBackground {
  constructor() {
    this.init();
    LeitstelleTransport.onWait = (state) => this.reportProviderWait(state);
    servePages();
    Follow.listen();
  }

  init() {
    chrome.runtime.onInstalled.addListener((details) => this.handleInstall(details));
    chrome.runtime.onStartup.addListener(() => this.setupContextMenu());
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      this.handleMessage(request, sender, sendResponse);
      return true;
    });
    this.setupContextMenu();
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  }

  async handleInstall(details) {
    if (details.reason === 'install') {
      await this.setDefaultSettings();
      // Bei Erstinstallation: Einstellungen öffnen
      chrome.tabs.create({ url: chrome.runtime.getURL('pages/options.html') });
    } else if (details.reason === 'update') {
      await this.recoverFromBrokenMigration();
      await this.migrateSettings();
    }
    await this.setupContextMenu();
  }

  /**
   * Recovery: Wenn die alte Migration Settings in 'swt-settings' gebündelt
   * und die einzelnen Keys gelöscht hat, werden sie wiederhergestellt.
   * Der gesamte Code liest einzelne Keys - 'swt-settings' wird nicht genutzt.
   */
  async recoverFromBrokenMigration() {
    try {
      const all = await chrome.storage.sync.get(null);
      const bundle = all['swt-settings'];
      if (!bundle) return; // Keine Migration passiert, alles OK

      // Prüfen ob einzelne Keys fehlen (z.B. apiType oder serviceUrl)
      if (all.apiType && all.serviceUrl !== undefined) {
        // Keys existieren, aber Bundle aufräumen
        await chrome.storage.sync.remove('swt-settings');
        return;
      }

      // Einzelne Keys aus dem Bundle wiederherstellen
      const restored = {};
      for (const [key, value] of Object.entries(bundle)) {
        if (!(key in all) || key === 'swt-settings') {
          restored[key] = value;
        }
      }

      if (Object.keys(restored).length > 0) {
        await chrome.storage.sync.set(restored);
        console.info('[SWT] Settings aus Bundle wiederhergestellt:', Object.keys(restored).join(', '));
      }

      // Bundle aufräumen (wird nicht mehr gebraucht)
      await chrome.storage.sync.remove('swt-settings');
    } catch (e) {
      console.warn('[SWT] Recovery fehlgeschlagen:', e.message);
    }
  }

  async migrateSettings() {
    const settings = await chrome.storage.sync.get();
    await chrome.storage.sync.remove(SWT.Storage.RETIRED);
    
    // Alte Installationen ohne apiType liefen stillschweigend über LibreTranslate: dabei bleiben
    if (!settings.apiType) {
      await chrome.storage.sync.set({
        apiType: 'libretranslate',
        lmStudioUrl: '',
        lmStudioModel: '',
        lmStudioTemperature: 0.1,
        lmStudioMaxTokens: 2000,
        lmStudioContext: 'general',
        lmStudioCustomPrompt: ''
      });
    }
  }
  async setupContextMenu() {
    try {
      await chrome.contextMenus.removeAll();

      chrome.contextMenus.create({
        id: 'TRANSLATE_SELECTION',
        title: chrome.i18n.getMessage('ctxTranslate', ['%s']),
        contexts: ['selection']
      });

      chrome.contextMenus.create({
        id: 'TRANSLATE_WORD',
        title: chrome.i18n.getMessage('ctxTranslateWord'),
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'TRANSLATE_PAGE_CMD',
        title: chrome.i18n.getMessage('ctxTranslatePage'),
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'separator1',
        type: 'separator',
        contexts: ['page', 'selection']
      });

      // Export-Untermenü
      chrome.contextMenus.create({
        id: 'EXPORT_MENU',
        title: chrome.i18n.getMessage('ctxExport'),
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'EXPORT_MARKDOWN_CMD',
        parentId: 'EXPORT_MENU',
        title: chrome.i18n.getMessage('ctxExportMarkdown'),
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'EXPORT_TEXT_CMD',
        parentId: 'EXPORT_MENU',
        title: chrome.i18n.getMessage('ctxExportText'),
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'separator2',
        type: 'separator',
        contexts: ['page']
      });

      chrome.contextMenus.create({
        id: 'OPEN_SIDEPANEL_CMD',
        title: chrome.i18n.getMessage('ctxOpenSidePanel'),
        contexts: ['page', 'selection']
      });

      chrome.contextMenus.create({
        id: 'OPEN_OPTIONS',
        title: chrome.i18n.getMessage('ctxSettings'),
        contexts: ['page']
      });

      chrome.contextMenus.onClicked.addListener((info, tab) => {
        this.handleContextMenuClick(info, tab);
      });
    } catch (e) {
      console.warn('Context menu error:', e);
    }
  }

  async handleContextMenuClick(info, tab) {
    try {
      switch (info.menuItemId) {
        case 'TRANSLATE_SELECTION':
          await this.translateAndShowResult(info.selectionText, tab);
          break;
        case 'TRANSLATE_WORD':
          await this.sendToContentScript(tab.id, { 
            action: 'TRANSLATE_WORD_AT_CURSOR',
            x: info.pageX || 0,
            y: info.pageY || 0
          });
          break;
        case 'TRANSLATE_PAGE_CMD':
          await this.sendToContentScript(tab.id, { action: 'TRANSLATE_PAGE', mode: 'replace' });
          break;
        case 'EXPORT_MARKDOWN_CMD':
          await this.sendToContentScript(tab.id, { action: 'EXPORT_MARKDOWN' });
          break;
        case 'EXPORT_TEXT_CMD':
          await this.sendToContentScript(tab.id, { action: 'EXPORT_TEXT' });
          break;
        case 'OPEN_SIDEPANEL_CMD':
          await chrome.sidePanel.open({ tabId: tab.id });
          if (info.selectionText) {
            setTimeout(() => {
              chrome.runtime.sendMessage({ action: 'SIDEPANEL_TRANSLATE', text: info.selectionText });
            }, 300);
          }
          break;
        case 'OPEN_OPTIONS':
          chrome.runtime.openOptionsPage();
          break;
      }
    } catch (e) {
      console.warn('Context menu click error:', e);
    }
  }

  async handleMessage(request, sender, sendResponse) {
    try {
      switch (request.action) {
        case 'TRANSLATE':
          const result = await this.translateText(request.text, request.source, request.target, request.pageUrl);
          sendResponse(result);
          break;

        case 'TEST_TRANSLATE':
          sendResponse(await this.testTranslate(request.text, request.settings));
          break;

        case 'TEST_LEITSTELLE':
          sendResponse(await LeitstelleTransport.testConnection({ leitstelleUrl: request.url }));
          break;

        case 'CANCEL_PROVIDER_WAIT':
          LeitstelleTransport.cancel();
          sendResponse({ success: true });
          break;

        case 'GET_HISTORY':
          const history = await this.getHistory();
          sendResponse({ success: true, history });
          break;

        case 'CLEAR_HISTORY':
          await this.clearHistory();
          sendResponse({ success: true });
          break;

        case 'DELETE_HISTORY_ENTRY':
          await this.deleteHistoryEntry(request.index);
          sendResponse({ success: true });
          break;

        case 'ADD_TO_HISTORY':
          await this.addToHistory(request.entry);
          sendResponse({ success: true });
          break;

        case 'OPEN_SIDE_PANEL':
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab) await chrome.sidePanel.open({ tabId: tab.id });
          sendResponse({ success: true });
          break;


        case 'GET_TOKEN_STATS':
          const tokenStats = await this.getTokenStats();
          sendResponse({ success: true, stats: tokenStats });
          break;


        case 'RESET_TOKEN_STATS':
          await this.resetTokenStats();
          sendResponse({ success: true });
          break;

        case 'PAGE_STATUS_CHANGED':
          // Status-Änderung an alle Extension-Pages weiterleiten
          chrome.runtime.sendMessage({ action: 'PAGE_STATUS_CHANGED' }).catch(() => {});
          sendResponse({ success: true });
          break;

        case 'BADGE_PROGRESS':
          this.setBadgeProgress(request.percent, sender.tab?.id);
          sendResponse({ success: true });
          break;

        case 'BADGE_COMPLETE':
          this.setBadgeComplete(sender.tab?.id);
          sendResponse({ success: true });
          break;

        case 'BADGE_ERROR':
          this.setBadgeError(sender.tab?.id);
          sendResponse({ success: true });
          break;

        case 'BADGE_RESET':
          this.setBadgeDefault(sender.tab?.id);
          sendResponse({ success: true });
          break;

        // === Speicher der Übersetzungen: Übersicht und Löschen ===
        case 'MEMORY':
          sendResponse({ success: true, result: await this.memory(request.ask, request.with) });
          break;

        // === Weiterklicken auf derselben Website ===
        case 'FOLLOW_SET':
          await Follow.set(sender.tab, request.follow);
          sendResponse({ success: true });
          break;
        case 'FOLLOW_GET':
          sendResponse({ success: true, follow: await Follow.get(sender.tab) });
          break;

        default:
          sendResponse({ success: false, error: 'Unknown action' });
      }
    } catch (e) {
      console.warn('Message handler error:', e);
      sendResponse({ success: false, error: e.message });
    }
  }

  async translateAndShowResult(text, tab) {
    if (!text?.trim()) return;

    const settings = await chrome.storage.sync.get(['sourceLang', 'targetLang']);
    const result = await this.translateText(
      text.trim(),
      settings.sourceLang || 'auto',
      settings.targetLang || 'de'
    );

    if (result.success) {
      await this.addToHistory({
        original: text.trim(),
        translated: result.translatedText,
        source: settings.sourceLang || 'auto',
        target: settings.targetLang || 'de',
        timestamp: Date.now(),
        apiType: result.apiType
      });

      await this.sendToContentScript(tab.id, {
        action: 'SHOW_TRANSLATION',
        original: text.trim(),
        translated: result.translatedText,
        alternatives: result.alternatives,
        contextNotes: result.contextNotes
      });
    } else {
      await this.sendToContentScript(tab.id, {
        action: 'SHOW_ERROR',
        message: result.error || 'Übersetzungsfehler'
      });
    }
  }

  /**
   * Freier Text aus Auswahl, Fenster oder Seitenleiste. Einzelne Wörter fragt die KI unmittelbar, denn dafür gibt es
   * Alternativen und Fachhinweise; alles andere geht über den gemeinsamen Speicher.
   */
  async translateText(text, source = 'auto', target = 'de', pageUrl = null) {
    const clean = text?.trim() || '';
    if (clean.length < 2) return { success: false, error: chrome.i18n.getMessage('errTextTooShort') };
    const settings = await loadProviderSettings(['showAlternatives']);
    const configError = this.providerConfigError(settings);
    if (configError) return { success: false, error: configError };

    const isPhrase = clean.split(/\s+/).length <= PHRASE_WORDS;
    if (!SWT.Providers.isLlm(settings.apiType)) return LibreTranslateProvider.translate(clean, source, target, settings);
    if (isPhrase && settings.showAlternatives !== false) {
      return { source: 'api', ...await this.translateWithLlm(clean, source, target, settings) };
    }
    return this.translateThroughMemory(clean, source, target, pageUrl, settings);
  }

  async translateThroughMemory(text, source, target, pageUrl, settings) {
    const from = source && source !== 'auto' ? source : await this.detectLanguage(text);
    if (from === target) return { success: false, error: chrome.i18n.getMessage('msgSameLanguage') };
    const parts = text.split(/(\n\s*\n)/);
    const texts = parts.map((part, nr) => ({ nr, text: part, format: 'fliesstext' })).filter((t) => t.text.trim());
    const answers = [...parts];
    let fresh = 0;
    try {
      const end = await translatorFor(settings).translate({
        direction: { von: from, nach: target, fachgebiet: SWT.Providers.subject(settings.lmStudioContext) },
        source: pageUrl ? { art: 'seite', adresse: pageUrl.split('#')[0] } : { art: 'text', adresse: 'textfeld', titel: 'Textfeld' },
        texts
      }, {
        signal: new AbortController().signal,
        onHits: (hits) => hits.forEach((h) => { answers[h.nr] = h.translation; if (h.fresh) fresh++; })
      });
      if (end.failed.length === texts.length) return { success: false, error: end.failed[0].reason };
      return { success: true, translatedText: answers.join(''), alternatives: [], apiType: settings.apiType, source: fresh ? 'api' : 'cache', tokens: 0 };
    } catch (e) {
      return { success: false, error: e.message, fatal: !!e.fatal };
    }
  }

  async detectLanguage(text) {
    const found = await chrome.i18n.detectLanguage(text).catch(() => null);
    const best = found?.languages?.[0]?.language;
    return best && best !== 'und' ? best.toLowerCase().split('-')[0] : 'en';
  }

  /** Fragen an den Speicher des gewählten Wegs: stats, sources, texts, preview, remove */
  async memory(ask, content) {
    if (!MEMORY_CALLS.includes(ask)) throw new Error('Unknown memory call');
    return translatorFor(await chrome.storage.sync.get('apiType'))[ask](content);
  }

  chatProvider(settings) {
    return CHAT_PROVIDERS[settings.apiType];
  }

  providerConfigError(settings) {
    if (SWT.Providers.isLlm(settings.apiType)) {
      return this.chatProvider(settings).configError(settings);
    }
    return settings.serviceUrl ? null : chrome.i18n.getMessage('errLibreNotConfigured');
  }

  /** Wartestand der Leitstelle sichtbar machen: Symbol, Titel und für alle Oberflächen im lokalen Speicher */
  async reportProviderWait(state) {
    try {
      if (state) {
        await chrome.storage.local.set({ [SWT.Providers.WAIT_KEY]: { ...state, at: Date.now() } });
        await chrome.action.setBadgeText({ text: '…' });
        await chrome.action.setBadgeBackgroundColor({ color: '#3b82f6' });
        await chrome.action.setTitle({ title: state.text });
      } else {
        await chrome.storage.local.remove(SWT.Providers.WAIT_KEY);
        await chrome.action.setBadgeText({ text: '' });
        await chrome.action.setTitle({ title: chrome.i18n.getMessage('appDefaultTitle') });
      }
    } catch (e) {
      console.warn('[Leitstelle] Wartestand:', e.message);
    }
  }

  /** Probeübersetzung aus den Einstellungen mit den Werten des Formulars (ohne Zwischenspeicher) */
  async testTranslate(text, settings) {
    if (SWT.Providers.isLlm(settings.apiType)) {
      return this.chatProvider(settings).translate(text, 'en', 'de', settings);
    }
    if (!settings.serviceUrl) {
      return { success: false, error: chrome.i18n.getMessage('errLibreNotConfigured') };
    }
    return LibreTranslateProvider.translate(text, 'en', 'de', settings);
  }

  async translateWithLibreTranslate(text, source, target, settings) {
    return LibreTranslateProvider.translate(text, source, target, settings);
  }

  async translateWithLlm(text, source, target, settings) {
    return this.chatProvider(settings).translate(
      text, source, target, settings,
      (usage) => this.updateTokenStats(usage)
    );
  }

  async sendToContentScript(tabId, message) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (e) {
      console.warn('Content script unreachable:', e);
      return null;
    }
  }

  async getHistory() {
    const data = await chrome.storage.local.get(['translationHistory']);
    return data.translationHistory || [];
  }

  async addToHistory(entry) {
    const history = await this.getHistory();
    history.unshift(entry);
    await chrome.storage.local.set({ translationHistory: history.slice(0, 100) });
  }

  async clearHistory() {
    await chrome.storage.local.set({ translationHistory: [] });
  }

  async deleteHistoryEntry(index) {
    const data = await chrome.storage.local.get(['translationHistory']);
    const history = data.translationHistory || [];
    if (index >= 0 && index < history.length) {
      history.splice(index, 1);
      await chrome.storage.local.set({ translationHistory: history });
    }
  }

  // === Token Statistics ===
  async getTokenStats() {
    const data = await chrome.storage.local.get(['tokenStats']);
    return data.tokenStats || {
      totalTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      requestCount: 0,
      lastUpdated: null
    };
  }

  async updateTokenStats(usage) {
    if (!usage) return;
    
    const stats = await this.getTokenStats();
    stats.totalTokens += usage.total_tokens || 0;
    stats.promptTokens += usage.prompt_tokens || 0;
    stats.completionTokens += usage.completion_tokens || 0;
    stats.requestCount += 1;
    stats.lastUpdated = Date.now();
    
    await chrome.storage.local.set({ tokenStats: stats });

    return stats;
  }

  async resetTokenStats() {
    await chrome.storage.local.set({ 
      tokenStats: {
        totalTokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        requestCount: 0,
        lastUpdated: null
      }
    });
  }

  async setDefaultSettings() {
    await chrome.storage.sync.set(SWT.Storage.defaultSettings);
  }

  // ========================================================================
  // Extension-Icon Badge und Hintergrund
  // ========================================================================

  _drawIcon(bgColor, size = 32) {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const r = size * 0.2; // Abrundung

    // Abgerundetes Quadrat
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(size - r, 0);
    ctx.quadraticCurveTo(size, 0, size, r);
    ctx.lineTo(size, size - r);
    ctx.quadraticCurveTo(size, size, size - r, size);
    ctx.lineTo(r, size);
    ctx.quadraticCurveTo(0, size, 0, size - r);
    ctx.lineTo(0, r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
    ctx.fillStyle = bgColor;
    ctx.fill();

    // "T" als Translate-Symbol (zentriert)
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${size * 0.55}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('T', size / 2, size / 2 + size * 0.03);

    return ctx.getImageData(0, 0, size, size);
  }

  setBadgeProgress(percent, tabId) {
    const text = percent >= 100 ? '100' : percent + '%';
    const opts = tabId ? { tabId } : {};
    chrome.action.setBadgeText({ text, ...opts });
    chrome.action.setBadgeBackgroundColor({ color: '#eab308', ...opts });
    chrome.action.setIcon({
      imageData: {
        16: this._drawIcon('#eab308', 16),
        32: this._drawIcon('#eab308', 32)
      },
      ...opts
    });
  }

  setBadgeComplete(tabId) {
    const opts = tabId ? { tabId } : {};
    chrome.action.setBadgeText({ text: '100', ...opts });
    chrome.action.setBadgeBackgroundColor({ color: '#22c55e', ...opts });
    chrome.action.setIcon({
      imageData: {
        16: this._drawIcon('#22c55e', 16),
        32: this._drawIcon('#22c55e', 32)
      },
      ...opts
    });
    // Nach 2 Sekunden zurücksetzen
    setTimeout(() => this.setBadgeDefault(tabId), 2000);
  }

  setBadgeError(tabId) {
    const opts = tabId ? { tabId } : {};
    chrome.action.setBadgeText({ text: '!', ...opts });
    chrome.action.setBadgeBackgroundColor({ color: '#ef4444', ...opts });
    chrome.action.setIcon({
      imageData: {
        16: this._drawIcon('#ef4444', 16),
        32: this._drawIcon('#ef4444', 32)
      },
      ...opts
    });
    // Nach 3 Sekunden zurücksetzen
    setTimeout(() => this.setBadgeDefault(tabId), 3000);
  }

  setBadgeDefault(tabId) {
    const opts = tabId ? { tabId } : {};
    chrome.action.setBadgeText({ text: '', ...opts });
    // Icon auf Standard zurücksetzen (aus manifest.json)
    chrome.action.setIcon({
      path: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' },
      ...opts
    });
  }
}

const translatorBackground = new TranslatorBackground();
