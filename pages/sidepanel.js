// Side Panel
// Refactored: Nutzt SWT.Utils, SWT.Toast, SWT.ApiBadge

// Überträgt den Zustand der Seite (shared/page-state.js) auf die Knöpfe
const ActionRenderer = {
  init() {
    this._els = {
      translate: document.getElementById('translatePage'),
      continue: document.getElementById('continuePage'),
      view: document.getElementById('restorePage'),
      loadCache: document.getElementById('loadCache')
    };
    this._badge = document.getElementById('cacheProgress');
    this._viewLabel = this._els.view.querySelector('span:last-child');
  },

  apply(actions) {
    for (const [name, el] of Object.entries(this._els)) {
      el.classList.toggle('disabled', !actions[name].enabled);
      el.classList.toggle('active', !!actions[name].active);
    }
    this._badge.textContent = actions.continue.badge;
    this._badge.classList.toggle('hidden', !actions.continue.badge);
    // Die Karte nennt, wohin sie wechselt
    this._viewLabel.textContent = chrome.i18n.getMessage(actions.view.shows === 'original' ? 'btnShowTranslation' : 'statusOriginal');
  }
};

// ==========================================================================

class SidePanelController {
  constructor() {
    this.currentTranslation = '';
    this.init();
  }

  async init() {
    await this.loadSettings();
    this.setupTabs();
    this.setupTranslation();
    this.setupContextSelector();
    this.setupHistory();
    this.setupCache();
    this.setupStats();
    this.setupActions();
    this.setupMessageListener();
  }

  async loadSettings() {
    const settings = await chrome.storage.sync.get([
      'sourceLang', 'targetLang', 'apiType', 'lmStudioContext',
      'languagesLibre', 'languagesLM'
    ]);

    // Sprachenlisten dynamisch befüllen
    const apiType = SWT.Providers.current(settings.apiType);
    const defaults = SWT.Storage.defaultSettings;
    const languages = SWT.Providers.isLlm(apiType)
      ? (settings.languagesLM || defaults.languagesLM)
      : (settings.languagesLibre || defaults.languagesLibre);
    this.populateLanguageSelects(languages, settings.sourceLang || 'auto', settings.targetLang || 'de');

    // API-Badge aktualisieren
    SWT.ApiBadge.update(apiType);
    
    // Kontext-Schalter laden und Sichtbarkeit steuern (v3.5.4)
    const contextRow = document.getElementById('contextRow');
    const contextSelect = document.getElementById('contextSelect');
    
    if (contextRow && contextSelect) {
      // Nur bei LLM anzeigen
      if (SWT.Providers.isLlm(apiType)) {
        contextRow.classList.remove('hidden');
        contextSelect.value = settings.lmStudioContext || 'general';
      } else {
        contextRow.classList.add('hidden');
      }
    }
  }

  populateLanguageSelects(languages, selectedSource, selectedTarget) {
    const sourceEl = document.getElementById('sourceLang');
    const targetEl = document.getElementById('targetLang');
    sourceEl.innerHTML = '';
    targetEl.innerHTML = '';

    for (const lang of languages) {
      sourceEl.appendChild(new Option(lang.name, lang.code));
      if (lang.code !== 'auto') {
        targetEl.appendChild(new Option(lang.name, lang.code));
      }
    }

    sourceEl.value = selectedSource;
    targetEl.value = selectedTarget;
    if (!sourceEl.value) sourceEl.value = 'auto';
    if (!targetEl.value) targetEl.value = 'de';
  }

  setupContextSelector() {
    const contextSelect = document.getElementById('contextSelect');
    if (!contextSelect) return;
    
    contextSelect.addEventListener('change', async () => {
      const newContext = contextSelect.value;
      
      // Automatisch speichern
      await chrome.storage.sync.set({ lmStudioContext: newContext });
      
      // Toast anzeigen
      const contextNames = {
        'general': chrome.i18n.getMessage('contextGeneral'),
        'automotive': chrome.i18n.getMessage('contextAutomotive'),
        'technical': chrome.i18n.getMessage('contextTechnical'),
        'medical': chrome.i18n.getMessage('contextMedical'),
        'legal': chrome.i18n.getMessage('contextLegal')
      };
      SWT.Toast.show(`${chrome.i18n.getMessage('spContext')}: ${contextNames[newContext] || newContext}`);
    });
    
    // Storage-Listener für Änderungen von Options-Seite oder Popup
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync') return;

      if (changes.lmStudioContext) {
        contextSelect.value = changes.lmStudioContext.newValue || 'general';
      }
      if (changes.apiType) {
        const contextRow = document.getElementById('contextRow');
        if (contextRow) {
          if (SWT.Providers.isLlm(changes.apiType.newValue)) {
            contextRow.classList.remove('hidden');
          } else {
            contextRow.classList.add('hidden');
          }
        }
        SWT.ApiBadge.update(changes.apiType.newValue);
        this.loadSettings();
      }
      if (changes.languagesLibre || changes.languagesLM) {
        this.loadSettings();
      }
      if (changes.sourceLang || changes.targetLang) {
        const srcEl = document.getElementById('sourceLang');
        const tgtEl = document.getElementById('targetLang');
        if (changes.sourceLang && srcEl) srcEl.value = changes.sourceLang.newValue;
        if (changes.targetLang && tgtEl) tgtEl.value = changes.targetLang.newValue;
      }
    });
  }

  setupTabs() {
    const tabs = document.querySelectorAll('.tab');
    const contents = document.querySelectorAll('.tab-content');

    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        const targetId = tab.dataset.tab;

        tabs.forEach(t => t.classList.remove('active'));
        contents.forEach(c => c.classList.remove('active'));

        tab.classList.add('active');
        document.getElementById(targetId).classList.add('active');
        
        // Aktiven Tab merken für Auto-Refresh
        this.activeTab = targetId;

        if (targetId === 'cache') this.memory.show();
        if (targetId === 'stats') { this.loadStats(); this.loadHistory(); }
      });
    });
    
    // Nur die Statistik läuft mit; die Übersicht des Speichers bleibt stehen, wo der Nutzer gerade liest
    this.activeTab = 'translate';
    setInterval(() => {
      if (this.activeTab === 'stats') this.loadStats();
    }, 2000);
  }

  setupTranslation() {
    const sourceText = document.getElementById('sourceText');
    const translateBtn = document.getElementById('translateBtn');
    const resultBox = document.getElementById('resultBox');
    const resultActions = document.getElementById('resultActions');

    translateBtn.addEventListener('click', () => this.translate());

    sourceText.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.translate();
      }
    });

    // Click-to-Copy für sourceText
    sourceText.addEventListener('click', (e) => {
      const text = sourceText.value.trim();
      if (text && e.detail === 2) { // Doppelklick
        navigator.clipboard.writeText(text);
        SWT.Toast.show(chrome.i18n.getMessage('msgSourceCopied'));
      }
    });

    // Click-to-Copy für resultBox
    resultBox.addEventListener('click', () => {
      if (this.currentTranslation) {
        navigator.clipboard.writeText(this.currentTranslation);
        resultBox.classList.add('copied');
        SWT.Toast.show('Übersetzung kopiert!');
        setTimeout(() => resultBox.classList.remove('copied'), 1500);
      }
    });

    document.getElementById('swapLangs').addEventListener('click', () => {
      const source = document.getElementById('sourceLang');
      const target = document.getElementById('targetLang');
      if (source.value !== 'auto') {
        const temp = source.value;
        source.value = target.value;
        target.value = temp;
        this.saveLanguages();
      }
    });

    document.getElementById('copyResult').addEventListener('click', () => {
      navigator.clipboard.writeText(this.currentTranslation);
      SWT.Toast.show(chrome.i18n.getMessage('msgCopied'));
    });

    const speakBtn = document.getElementById('speakResult');
    const setSpeakState = (mode) => {
      const icons = { idle: 'volumeUp', speaking: 'stop' };
      const labels = { idle: chrome.i18n.getMessage('btnReadAloud'), speaking: chrome.i18n.getMessage('btnStop') };
      speakBtn.innerHTML = `${SWT.Icons.svg(icons[mode])} ${labels[mode]}`;
    };

    speakBtn.addEventListener('click', () => {
      if (speechSynthesis.speaking) {
        speechSynthesis.cancel();
        setSpeakState('idle');
        return;
      }
      setSpeakState('speaking');
      const targetLang = document.getElementById('targetLang').value;
      const utterance = new SpeechSynthesisUtterance(this.currentTranslation);
      utterance.lang = SWT.Utils.getLangCode(targetLang);
      utterance.onend = () => setSpeakState('idle');
      speechSynthesis.speak(utterance);
    });

    document.getElementById('sourceLang').addEventListener('change', () => this.saveLanguages());
    document.getElementById('targetLang').addEventListener('change', () => this.saveLanguages());

    // Clear-Buttons
    document.getElementById('clearSource').addEventListener('click', () => {
      document.getElementById('sourceText').value = '';
      document.getElementById('sourceText').focus();
    });

    document.getElementById('clearResult').addEventListener('click', () => {
      document.getElementById('resultBox').innerHTML = '<span class="placeholder">Übersetzung erscheint hier...</span>';
      document.getElementById('resultActions').style.display = 'none';
      this.currentTranslation = '';
    });
  }

  async translate() {
    const sourceText = document.getElementById('sourceText').value.trim();
    if (!sourceText) return;

    const translateBtn = document.getElementById('translateBtn');
    const resultBox = document.getElementById('resultBox');
    const resultActions = document.getElementById('resultActions');
    const contextNotes = document.getElementById('contextNotes');
    const contextNotesText = document.getElementById('contextNotesText');

    const sourceLang = document.getElementById('sourceLang').value;
    const targetLang = document.getElementById('targetLang').value;

    const setTranslateLoading = (loading) => {
      translateBtn.disabled = loading;
      if (loading) {
        const from = SWT.Utils.getLangName(sourceLang);
        const to = SWT.Utils.getLangName(targetLang);
        translateBtn.innerHTML = `<div class="spinner"></div> ${from} \u2192 ${to}`;
      } else {
        translateBtn.innerHTML = `${SWT.Icons.svg('translate')} Übersetzen`;
      }
    };

    const showResult = (text, isError) => {
      resultBox.classList.toggle('error', isError);
      resultBox.textContent = text;
      if (!isError) resultActions.style.display = 'flex';
    };

    setTranslateLoading(true);
    if (contextNotes) contextNotes.classList.remove('show');

    try {
      const result = await chrome.runtime.sendMessage({
        action: 'TRANSLATE', text: sourceText, source: sourceLang, target: targetLang
      });

      if (result.success) {
        showResult(result.translatedText, false);
        this.currentTranslation = result.translatedText;

        // Source-Indikator im Badge und Pipeline
        SWT.ApiBadge.showSource(result.source || null);
        if (result.contextNotes && contextNotes && contextNotesText) {
          contextNotesText.textContent = result.contextNotes;
          contextNotes.classList.add('show');
        }

        await chrome.runtime.sendMessage({
          action: 'ADD_TO_HISTORY',
          entry: { original: sourceText, translated: result.translatedText,
                   source: sourceLang, target: targetLang,
                   timestamp: Date.now(), apiType: result.apiType }
        });
      } else {
        showResult('Fehler: ' + (result.error || 'Unbekannt'), true);
      }
    } catch (error) {
      showResult('Verbindungsfehler: ' + error.message, true);
    }

    setTranslateLoading(false);
  }

  async saveLanguages() {
    const sourceLang = document.getElementById('sourceLang').value;
    const targetLang = document.getElementById('targetLang').value;
    await chrome.storage.sync.set({ sourceLang, targetLang });
  }

  setupActions() {
    ActionRenderer.init();

    const actions = {
      translatePage:    { action: 'TRANSLATE_PAGE', data: { mode: 'replace' }, delays: [500] },
      continuePage:     { action: 'TRANSLATE_PAGE', data: { mode: 'continue' }, delays: [500] },
      restorePage:      { action: 'TOGGLE_TRANSLATION', data: {}, delays: [500] },
      loadCache:        { action: 'LOAD_CACHED_TRANSLATION', data: {}, delays: [2000, 5000] }
    };

    for (const [id, cfg] of Object.entries(actions)) {
      document.getElementById(id).addEventListener('click', async () => {
        if (document.getElementById(id).classList.contains('disabled')) return;
        await this.sendPageAction(cfg.action, cfg.data);
        for (const ms of cfg.delays) {
          setTimeout(() => this.updateActionStates(), ms);
        }
      });
    }

    // Einklappbare Sektionen
    const actionsHeader = document.getElementById('actionsHeader');
    const actionsContent = document.getElementById('actionsContent');
    if (actionsHeader && actionsContent) {
      chrome.storage.sync.get({ actionsCollapsed: false }, (s) => {
        if (s.actionsCollapsed) {
          actionsHeader.classList.add('collapsed');
          actionsContent.classList.add('collapsed');
        }
      });
      actionsHeader.addEventListener('click', () => {
        const collapsed = actionsHeader.classList.toggle('collapsed');
        actionsContent.classList.toggle('collapsed');
        chrome.storage.sync.set({ actionsCollapsed: collapsed });
      });
    }

    // Toggles: ID -> { storageKey, default }
    const toggles = {
      toggleHoverOriginal: { key: 'showOriginalInTooltip', default: true },
      toggleHighlight:     { key: 'highlightTranslated',   default: false },
      toggleAutoLoadCache: { key: 'autoLoadCache',         default: false },
      toggleWholePage:     { key: 'wholePage',             default: false }
    };

    const followMode = document.getElementById('followMode');
    chrome.storage.sync.get({ followMode: SWT.Storage.defaultSettings.followMode }, (s) => { followMode.value = s.followMode; });
    followMode.addEventListener('change', () => chrome.storage.sync.set({ followMode: followMode.value }));

    for (const [id, cfg] of Object.entries(toggles)) {
      const el = document.getElementById(id);
      if (!el) continue;
      chrome.storage.sync.get([cfg.key], (s) => {
        el.checked = cfg.default ? s[cfg.key] !== false : s[cfg.key] === true;
      });
      el.addEventListener('change', () => {
        chrome.storage.sync.set({ [cfg.key]: el.checked });
      });
    }

    // Donate Link
    document.getElementById('donateLink')?.addEventListener('click', (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL('pages/donate.html') });
    });

    document.getElementById('openOptions').addEventListener('click', (e) => {
      e.preventDefault();
      chrome.runtime.openOptionsPage();
    });

    document.getElementById('openGuide')?.addEventListener('click', (e) => {
      e.preventDefault();
      const guidePage = chrome.i18n.getUILanguage().startsWith('de') ? 'guide.html' : 'guide_en.html';
      chrome.tabs.create({ url: chrome.runtime.getURL('pages/' + guidePage) });
    });

    // Initial Status prüfen
    setTimeout(() => this.updateActionStates(), 300);

    // Regelmäßig Status aktualisieren (alle 10 Sekunden - reduziert für Performance)
    setInterval(() => this.updateActionStates(), 10000);

    // Bei Tab-Wechsel oder Sichtbarkeit aktualisieren
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.updateActionStates();
      }
    });

    // Bei Tab-Aktivierung im Browser
    chrome.tabs.onActivated?.addListener(() => {
      setTimeout(() => this.updateActionStates(), 100);
    });
  }

  async updateActionStates() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const info = tab?.id ? await chrome.tabs.sendMessage(tab.id, { action: 'GET_PAGE_INFO' }).catch(() => null) : null;
    ActionRenderer.apply(SWT.PageState.deriveActions(info));
    this.showCounts(info);
  }

  async sendPageAction(action, data = {}) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        await chrome.tabs.sendMessage(tab.id, { action, ...data });
        // Kein Toast hier -- die Aktion zeigt eigenes Feedback
      }
    } catch (e) {
      SWT.Toast.show(chrome.i18n.getMessage('errPageNotReachable'));
    }
  }

  setupHistory() {
    document.getElementById('clearHistory').addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ action: 'CLEAR_HISTORY' });
      this.loadHistory();
      SWT.Toast.show(chrome.i18n.getMessage('msgHistoryCleared'));
    });

    // Event-Delegation: Einmal binden, funktioniert auch nach innerHTML-Rebuild
    const historyList = document.getElementById('historyList');
    historyList.addEventListener('click', async (e) => {
      // Löschen
      const deleteBtn = e.target.closest('.delete-history');
      if (deleteBtn) {
        e.stopPropagation();
        const idx = parseInt(deleteBtn.dataset.index);
        await chrome.runtime.sendMessage({ action: 'DELETE_HISTORY_ENTRY', index: idx });
        this.loadHistory();
        return;
      }

      // Klick auf Eintrag -> in Übersetzen-Tab übernehmen
      const content = e.target.closest('.history-item-content');
      if (content) {
        const item = content.closest('.history-item');
        document.getElementById('sourceText').value = item.dataset.original;
        document.getElementById('resultBox').textContent = item.dataset.translated;
        this.currentTranslation = item.dataset.translated;
        document.getElementById('resultActions').style.display = 'flex';
        document.querySelector('.tab[data-tab="translate"]').click();
      }
    });
  }

  async loadHistory() {
    const historyList = document.getElementById('historyList');

    try {
      const response = await chrome.runtime.sendMessage({ action: 'GET_HISTORY' });
      const history = response.history || [];

      const clearBtn = document.getElementById('clearHistory');
      if (history.length === 0) {
        if (clearBtn) clearBtn.disabled = true;
        historyList.innerHTML = `
          <div class="history-empty">
            ${SWT.Icons.svg('history')}
            <p>Noch keine Übersetzungen</p>
          </div>
        `;
        return;
      }
      if (clearBtn) clearBtn.disabled = false;

      historyList.innerHTML = history.map((item, idx) => `
        <div class="history-item" data-index="${idx}" data-original="${SWT.Utils.escapeAttr(item.original)}" data-translated="${SWT.Utils.escapeAttr(item.translated)}">
          <div class="history-item-content">
            <div class="history-original">${SWT.Utils.escapeHtml(item.original)}</div>
            <div class="history-translated">${SWT.Utils.escapeHtml(item.translated)}</div>
            <div class="history-meta">${SWT.Utils.formatDate(item.timestamp)} · ${item.source} -> ${item.target}</div>
          </div>
          <button class="cache-item-btn delete-history" data-index="${idx}">${SWT.Icons.svg('trash')}</button>
        </div>
      `).join('');

      // Event-Handling per Delegation in setupHistory()
    } catch (e) {
      console.warn('History error:', e);
    }
  }

  setupCache() {
    this.memory = new SWT.MemoryView(document.getElementById('cache'));
    // Anderer Tab: "Diese Seite" meint jetzt eine andere
    chrome.tabs.onActivated.addListener(() => { if (this.activeTab === 'cache') this.memory.show(); });
  }

  setupStats() {
    // Token Reset Button
    const resetTokensBtn = document.getElementById('resetTokens');
    if (resetTokensBtn) {
      resetTokensBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ action: 'RESET_TOKEN_STATS' });
        this.loadStats();
        SWT.Toast.show(chrome.i18n.getMessage('msgTokensReset'));
      });
    }
    
  }

  async loadStats() {
    try {
      // Token-Stats laden
      const response = await chrome.runtime.sendMessage({ action: 'GET_TOKEN_STATS' });
      
      if (response.success && response.stats) {
        const stats = response.stats;

        const totalEl = document.getElementById('totalTokens');
        const promptEl = document.getElementById('promptTokens');
        const completionEl = document.getElementById('completionTokens');
        const requestEl = document.getElementById('requestCount');

        if (totalEl) totalEl.textContent = this.formatNumber(stats.totalTokens);
        if (promptEl) promptEl.textContent = this.formatNumber(stats.promptTokens);
        if (completionEl) completionEl.textContent = this.formatNumber(stats.completionTokens);
        if (requestEl) requestEl.textContent = this.formatNumber(stats.requestCount);
        document.getElementById('cachedTexts').textContent = this.formatNumber(stats.cachedTexts || 0);
        document.getElementById('freshTexts').textContent = this.formatNumber(stats.freshTexts || 0);
        
        // Letzte Aktualisierung anzeigen
        const lastUpdateEl = document.getElementById('statsLastUpdate');
        if (lastUpdateEl) {
          const now = new Date();
          lastUpdateEl.textContent = `Aktualisiert: ${now.toLocaleTimeString('de-DE')}`;
        }
      }
    } catch (e) {
      console.warn('Stats error:', e);
    }
  }

  formatNumber(num) {
    if (num >= 1000000) {
      return (num / 1000000).toFixed(1) + 'M';
    } else if (num >= 10000) {
      return (num / 1000).toFixed(1) + 'K';
    }
    return num.toLocaleString('de-DE');
  }

  setupMessageListener() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.action === 'SIDEPANEL_TRANSLATE') {
        document.getElementById('sourceText').value = request.text;
        this.translate();
      } else if (request.action === 'SIDEPANEL_SHOW_CACHE') {
        document.querySelector('.tab[data-tab="cache"]').click();
      } else if (request.action === 'PAGE_STATUS_CHANGED') {
        // Status-Update vom Content-Script
        this.updateActionStates();
      }
    });
  }

  /** Woher die Texte der Seite kommen: aus dem Speicher, neu übersetzt, noch offen */
  showCounts(info) {
    const view = document.getElementById('pipelineView');
    const active = info?.isActive;
    view.classList.toggle('idle', !active);
    const parts = [
      ['source-cache', 'progressFromCache', active ? info.counts.cache : 0],
      ['source-api', 'progressFresh', active ? info.counts.fresh : 0],
      ['step-open', 'countOpen', active ? info.remaining : 0]
    ];
    document.getElementById('pipelineSteps').replaceChildren(...parts.map(([css, key, n]) => {
      const step = document.createElement('span');
      step.className = `pipeline-step ${css}`;
      step.textContent = chrome.i18n.getMessage(key, [n.toLocaleString(chrome.i18n.getUILanguage())]);
      return step;
    }));
  }
}

new SidePanelController();

// Wartestand der Leitstelle (ausgelastet, Rechner schläft) als Hinweis statt Fehler
SWT.Providers.onWait((state) => {
  if (state) SWT.Toast.show(state.text, 'info', 5000);
});
