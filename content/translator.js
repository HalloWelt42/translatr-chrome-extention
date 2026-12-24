/**
 * Smart Translator - Inhaltsskript
 *
 * Auswahl übersetzen (Symbol, Fenster mit Alternativen) und Nachrichten annehmen. Die Übersetzung ganzer Seiten steht in
 * page-control.js (Bedienung), page-session.js (Ablauf), scanner.js und segment.js (Seite lesen und schreiben).
 */

class SmartTranslator {
  constructor() {
    this.settings = {};
    this.selectionIcon = null;
    this.tooltip = null;
    this.progressOverlay = null;
    this.translationRequestId = 0; // Für Request-Tracking

    this.init();
  }

  /**
   * Robuster sendMessage Wrapper mit Retry-Logik
   * Fängt "message channel closed" Fehler ab und versucht erneut
   * @param {Object} message - Die Nachricht
   * @param {number} maxRetries - Maximale Wiederholungen (default: 2)
   * @param {number} retryDelay - Verzögerung zwischen Retries in ms (default: 100)
   * @returns {Promise<Object>} - Die Antwort oder {success: false, error: ...}
   */
  async sendMessageSafe(message, maxRetries = 2, retryDelay = 100) {
    if (!chrome.runtime?.id) return { success: false, error: 'context_invalidated' };
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const result = await chrome.runtime.sendMessage(message);
        // Erfolg - prüfe auf undefined (Service Worker nicht verfügbar)
        if (result === undefined) {
          throw new Error('No response from service worker');
        }
        return result;
      } catch (error) {
        const errorMsg = error?.message || String(error);
        const isChannelClosed = errorMsg.includes('message channel closed') ||
                                errorMsg.includes('Receiving end does not exist') ||
                                errorMsg.includes('Extension context invalidated') ||
                                errorMsg.includes('No response from service worker');
        
        if (isChannelClosed && attempt < maxRetries) {
          // Kurz warten und erneut versuchen
          await new Promise(r => setTimeout(r, retryDelay * (attempt + 1)));
          continue;
        }
        
        // Extension-Kontext ungültig = still ignorieren (Extension wurde neu geladen)
        if (errorMsg.includes('Extension context invalidated')) {
          return { success: false, error: 'context_invalidated' };
        }
        console.warn('[SWT] sendMessage:', errorMsg);
        return { success: false, error: errorMsg };
      }
    }
    return { success: false, error: 'Max retries exceeded' };
  }

  // Status-Änderung an Sidepanel/Popup melden
  notifyStatusChange() {
    try {
      if (chrome.runtime?.id) {
        chrome.runtime.sendMessage({ action: 'PAGE_STATUS_CHANGED' }).catch(() => {});
      }
    } catch (e) {}
  }

  async init() {
    if (!chrome.runtime?.id) return;
    try {
      await this.loadSettings();
      this.setupEventListeners();
      chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        this.handleMessage(request, sendResponse);
        return true;
      });
      // Wartestand der Leitstelle (ausgelastet, Rechner schläft) statt Fehler zeigen
      SWT.Providers.onWait((state) => this.showProviderWait(state));
      chrome.storage.onChanged.addListener((changes, area) => { if (area === 'sync') this.onSettingsChanged(changes); });
      await this.setupPage();
    } catch (e) {
      if (!String(e).includes('invalidated')) console.warn('[SWT] init:', e.message);
    }
  }

  async onSettingsChanged(changes) {
    if (!chrome.runtime?.id) return;
    await this.loadSettings();
    if (changes.highlightTranslated) this.session?.setHighlight(this.settings.highlightTranslated);
    if (changes.wholePage && this.session?.active) {
      this.session.wholePage = this.settings.wholePage;
      this.session.pause(this.session.paused);
    }
    // Andere Richtung oder anderer Weg: die Seite von vorn, sonst stünden zwei Sprachen nebeneinander
    if (this.session?.active && ['apiType', 'sourceLang', 'targetLang', 'lmStudioContext', 'skipCodeBlocks', 'skipBlockquotes'].some((k) => changes[k])) {
      const translate = this.session.mayTranslate;
      this.session.end();
      await this.startPage({ translate });
    }
  }

  async loadSettings() {
    this.settings = await chrome.storage.sync.get(SWT.Storage.defaultSettings);
    this.settings.apiType = SWT.Providers.current(this.settings.apiType);
    // Feste Werte ohne Einstellung
    Object.assign(this.settings, { selectionIconDelay: 200, tooltipPosition: 'below', useTabsForAlternatives: true, tabWordThreshold: 20, ttsLanguage: 'auto' });
  }

  // === Event Listeners ===
  setupEventListeners() {
    document.addEventListener('mouseup', (e) => this.handleMouseUp(e));
    document.addEventListener('mousedown', (e) => this.handleMouseDown(e));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.hideSelectionIcon();
        this.hideTooltip();
      }
    });

    document.addEventListener('scroll', () => {
      this.hideSelectionIcon();
    }, { passive: true });
  }

  handleMouseDown(e) {
    if (!e.target.closest('.swt-ui')) {
      this.hideSelectionIcon();
      // Tooltip schließen wenn woanders geklickt
      if (this.tooltip) {
        this.hideTooltip();
      }
      // Laufende Übersetzung abbrechen
      this.hideLoadingTooltip();
      this.translationRequestId++;
    }
  }

  handleMouseUp(e) {
    if (e.target.closest('.swt-ui')) return;

    setTimeout(() => {
      const selection = window.getSelection();
      const text = selection.toString().trim();

      if (!chrome.runtime?.id) return;

      chrome.storage.sync.get(["showSelectionIcon"], (s) => {
        const showIcon = s.showSelectionIcon !== false;

        if (text.length > 0 && showIcon) {
          this.showSelectionIcon(selection, e);
        } else {
          this.hideSelectionIcon();
        }
      });
    }, this.settings.selectionIconDelay);
  }

  // === Selection Icon ===
  showSelectionIcon(selection, mouseEvent) {
    this.hideSelectionIcon();

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();

    // WICHTIG: Text und Position JETZT speichern, bevor die Selection verloren geht
    const selectedText = selection.toString().trim();
    const savedPosition = {
      top: rect.bottom + window.scrollY + 10,
      left: rect.left + (rect.width / 2)
    };

    this.selectionIcon = document.createElement('div');
    this.selectionIcon.className = 'swt-ui swt-selection-icon';
    this.selectionIcon.innerHTML = SWT.Icons.svg('translate');

    const iconSize = 32;
    let left = rect.right + 8;
    let top = rect.top + window.scrollY - 4;

    if (left + iconSize > window.innerWidth) {
      left = rect.left - iconSize - 8;
    }

    this.selectionIcon.style.cssText = `position: absolute; left: ${left}px; top: ${top}px;`;

    this.selectionIcon.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // Verwende die GESPEICHERTEN Werte, nicht die aktuelle Selection
      if (selectedText) {
        this.translateSelection(selectedText, savedPosition);
      }
      this.hideSelectionIcon();
    });

    document.body.appendChild(this.selectionIcon);
    requestAnimationFrame(() => this.selectionIcon?.classList.add('swt-visible'));
  }

  hideSelectionIcon() {
    if (this.selectionIcon) {
      this.selectionIcon.remove();
      this.selectionIcon = null;
    }
  }

  // === Tooltip ===
  showTooltip(original, translated, alternatives = [], position = null) {
    // Vorherigen Tooltip entfernen
    if (this.tooltip) {
      this.tooltip.remove();
    }

    const tooltip = document.createElement('div');
    tooltip.className = 'swt-ui swt-tooltip';

    const hasAlternatives = this.settings.showAlternatives && alternatives?.length > 0;
    
    // Wörter zählen
    const wordCount = original ? original.trim().split(/\s+/).length : 0;
    const tabThreshold = this.settings.tabWordThreshold || 20;
    
    // Tabs nur bei langen Texten (> threshold Wörter) UND wenn Alternativen vorhanden
    const useTabs = hasAlternatives && this.settings.useTabsForAlternatives && wordCount > tabThreshold;

    // Aktionsleiste OBEN
    let content = `
      <div class="swt-tooltip-actions">
        <button class="swt-action swt-copy" title="${chrome.i18n.getMessage('btnCopy')}">
          ${SWT.Icons.svg('copy')}
        </button>
        ${this.settings.enableTTS ? `
        <button class="swt-action swt-speak" title="${chrome.i18n.getMessage('btnReadAloud')}">
          ${SWT.Icons.svg('volumeUp')}
        </button>
        ` : ''}
        <button class="swt-action swt-close" title="${chrome.i18n.getMessage('btnClose')}">
          ${SWT.Icons.svg('close')}
        </button>
      </div>
    `;

    // Original anzeigen
    if (this.settings.showOriginalInTooltip && original) {
      content += `<div class="swt-tooltip-original">${this.escapeHtml(original)}</div>`;
    }

    // Mit Tabs für Alternativen (bei längeren Texten)
    if (useTabs) {
      content += `<div class="swt-tooltip-tabs">`;
      content += `<button class="swt-tab active" data-index="0">1</button>`;
      alternatives.slice(0, 3).forEach((_, i) => {
        content += `<button class="swt-tab" data-index="${i + 1}">${i + 2}</button>`;
      });
      content += `</div>`;

      content += `<div class="swt-tooltip-content">`;
      content += `<div class="swt-tab-panel active" data-index="0">${this.escapeHtml(translated)}</div>`;
      alternatives.slice(0, 3).forEach((alt, i) => {
        content += `<div class="swt-tab-panel" data-index="${i + 1}">${this.escapeHtml(alt)}</div>`;
      });
      content += `</div>`;
    } else {
      // Standard-Layout ohne Tabs
      content += `<div class="swt-tooltip-content">`;
      content += `<div class="swt-translated">${this.escapeHtml(translated)}</div>`;

      if (hasAlternatives) {
        content += `<div class="swt-alternatives">`;
        alternatives.slice(0, 3).forEach(alt => {
          content += `<span class="swt-alt">${this.escapeHtml(alt)}</span>`;
        });
        content += `</div>`;
      }
      content += `</div>`;
    }

    tooltip.innerHTML = content;

    // Position - verwende übergebene Position oder berechne aus Selection
    let top, left;

    if (position) {
      top = position.top;
      left = position.left;
    } else {
      const selection = window.getSelection();
      if (selection.rangeCount > 0 && selection.toString().trim().length > 0) {
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        top = rect.bottom + window.scrollY + 10;
        left = rect.left + (rect.width / 2);
      } else {
        top = window.innerHeight / 3 + window.scrollY;
        left = window.innerWidth / 2;
      }
    }

    tooltip.style.cssText = `position: absolute; left: ${left}px; top: ${top}px; transform: translateX(-50%);`;

    document.body.appendChild(tooltip);

    // Tab-Switching
    if (useTabs) {
      tooltip.querySelectorAll('.swt-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          const index = tab.dataset.index;
          tooltip.querySelectorAll('.swt-tab').forEach(t => t.classList.remove('active'));
          tooltip.querySelectorAll('.swt-tab-panel').forEach(p => p.classList.remove('active'));
          tab.classList.add('active');
          tooltip.querySelector(`.swt-tab-panel[data-index="${index}"]`)?.classList.add('active');
        });
      });
    }

    // Alternative klickbar zum Kopieren
    tooltip.querySelectorAll('.swt-alt').forEach(alt => {
      alt.addEventListener('click', () => {
        navigator.clipboard.writeText(alt.textContent);
        this.showNotification(chrome.i18n.getMessage('msgAltCopied'), 'success');
      });
    });

    // Event Listener für Buttons
    tooltip.querySelector('.swt-copy').addEventListener('click', () => {
      // Bei Tabs: aktiven Tab kopieren
      const activePanel = tooltip.querySelector('.swt-tab-panel.active');
      const textToCopy = activePanel ? activePanel.textContent : translated;
      navigator.clipboard.writeText(textToCopy);
      this.showNotification(chrome.i18n.getMessage('msgCopied'), 'success');
    });

    tooltip.querySelector('.swt-speak')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      
      // Wenn gerade spricht → stoppen
      if (speechSynthesis.speaking) {
        speechSynthesis.cancel();
        btn.innerHTML = SWT.Icons.svg('volumeUp');
        btn.title = chrome.i18n.getMessage('btnReadAloud');
        return;
      }
      
      const activePanel = tooltip.querySelector('.swt-tab-panel.active');
      const textToSpeak = activePanel ? activePanel.textContent : translated;
      
      // Button auf Stop ändern
      btn.innerHTML = SWT.Icons.svg('stop');
      btn.title = chrome.i18n.getMessage('btnStop');
      
      this.speak(textToSpeak, () => {
        // Zurück auf Play wenn fertig
        btn.innerHTML = SWT.Icons.svg('volumeUp');
        btn.title = chrome.i18n.getMessage('btnReadAloud');
      });
    });

    tooltip.querySelector('.swt-close').addEventListener('click', () => {
      tooltip.classList.remove('swt-visible');
      setTimeout(() => tooltip.remove(), 200);
    });

    this.tooltip = tooltip;

    requestAnimationFrame(() => tooltip.classList.add('swt-visible'));
    this.adjustTooltipPosition(tooltip);
  }

  makeDraggable(element) {
    let isDragging = false;
    let startX, startY, startLeft, startTop;

    const header = element.querySelector('.swt-tooltip-content') || element;

    header.style.cursor = 'move';

    header.addEventListener('mousedown', (e) => {
      if (e.target.closest('.swt-tooltip-actions')) return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = element.getBoundingClientRect();
      startLeft = rect.left + window.scrollX;
      startTop = rect.top + window.scrollY;
      element.style.transform = 'none';
      element.style.left = startLeft + 'px';
      element.style.top = startTop + 'px';
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      element.style.left = (startLeft + dx) + 'px';
      element.style.top = (startTop + dy) + 'px';
    });

    document.addEventListener('mouseup', () => {
      isDragging = false;
    });
  }

  adjustTooltipPosition(tooltip) {
    const rect = tooltip.getBoundingClientRect();
    const padding = 10;

    if (rect.right > window.innerWidth - padding) {
      tooltip.style.left = (parseFloat(tooltip.style.left) - (rect.right - window.innerWidth + padding)) + 'px';
    }
    if (rect.left < padding) {
      tooltip.style.left = (parseFloat(tooltip.style.left) + (padding - rect.left)) + 'px';
    }
  }

  hideTooltip() {
    if (this.tooltip) {
      this.tooltip.classList.remove('swt-visible');
      setTimeout(() => {
        this.tooltip?.remove();
        this.tooltip = null;
      }, 200);
    }
  }

  // === Übersetzungsfunktionen ===
  async translateSelection(text, position = null) {
    if (!text || text.trim().length === 0) return;

    // Request-ID um veraltete Antworten zu ignorieren
    const requestId = ++this.translationRequestId;

    // Zeige Loading-Spinner sofort
    this.showLoadingTooltip(position);

    try {
      const result = await this.sendMessageSafe({
        action: 'TRANSLATE',
        text: text.trim(),
        source: this.settings.sourceLang,
        target: this.settings.targetLang,
        pageUrl: window.location.href
      });

      // Prüfe ob dies noch die aktuelle Anfrage ist
      if (requestId !== this.translationRequestId) {
        return;
      }

      // Entferne Loading-Tooltip
      this.hideLoadingTooltip();

      // Prüfe ob result existiert und success hat
      if (result && result.success) {
        this.showTooltip(text.trim(), result.translatedText, result.alternatives, position);
      } else if (result && result.error) {
        this.showNotification(result.error, 'error');
      }
    } catch (error) {
      // Nur Fehler anzeigen wenn noch aktuelle Anfrage
      if (requestId === this.translationRequestId) {
        this.hideLoadingTooltip();
        console.warn('translateSelection error:', error);
        this.showNotification('Fehler: ' + error.message, 'error');
      }
    }
  }

  // Loading-Spinner Tooltip
  showLoadingTooltip(position) {
    this.hideLoadingTooltip();
    
    const loader = document.createElement('div');
    loader.className = 'swt-ui swt-loading-tooltip';
    loader.innerHTML = `
      <div class="swt-spinner"></div>
      <span>Übersetze...</span>
    `;

    let top, left;
    if (position) {
      top = position.top;
      left = position.left;
    } else {
      const selection = window.getSelection();
      if (selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        top = rect.bottom + window.scrollY + 10;
        left = rect.left + (rect.width / 2);
      } else {
        top = window.innerHeight / 3 + window.scrollY;
        left = window.innerWidth / 2;
      }
    }

    loader.style.cssText = `position: absolute; left: ${left}px; top: ${top}px; transform: translateX(-50%);`;
    document.body.appendChild(loader);
    this._loadingTooltip = loader;
    
    requestAnimationFrame(() => loader.classList.add('swt-visible'));
  }

  hideLoadingTooltip() {
    if (this._loadingTooltip) {
      this._loadingTooltip.remove();
      this._loadingTooltip = null;
    }
  }

  // === Message Handler ===
  handleMessage(request, sendResponse) {
    switch (request.action) {
      case 'GET_SELECTION':
        sendResponse({ text: window.getSelection().toString().trim() });
        break;

      case 'SHOW_TRANSLATION':
        this.showTooltip(request.original, request.translated, request.alternatives);
        sendResponse({ success: true });
        break;

      case 'SHOW_ERROR':
        this.showNotification(request.message, 'error');
        sendResponse({ success: true });
        break;

      case 'TRANSLATE_PAGE':
        this.translatePage(request.mode || 'replace');
        sendResponse({ success: true });
        break;

      case 'RESTORE_PAGE':
        this.showView('original');
        sendResponse({ success: true });
        break;

      case 'TOGGLE_TRANSLATION':
        this.toggleTranslation();
        sendResponse({ success: true });
        break;

      case 'EXPORT_MARKDOWN':
        if (!this._exportLock) {
          this._exportLock = true;
          this.exportAsMarkdown();
          setTimeout(() => this._exportLock = false, 500);
        }
        sendResponse({ success: true });
        break;

      case 'EXPORT_TEXT':
        if (!this._exportLock) {
          this._exportLock = true;
          this.exportAsText();
          setTimeout(() => this._exportLock = false, 500);
        }
        sendResponse({ success: true });
        break;

      case 'LOAD_CACHED_TRANSLATION':
        this.startPage({ translate: false }).then((loaded) => sendResponse({ success: loaded }));
        break;

      case 'GET_PAGE_INFO':
        sendResponse(this.pageInfo());
        break;

      case 'TRANSLATE_WORD_AT_CURSOR':
        if (request.word) {
          this.translateSelection(request.word);
        }
        sendResponse({ success: true });
        break;

      default:
        sendResponse({ success: false, error: 'Unknown action: ' + request.action });
    }
  }
}
