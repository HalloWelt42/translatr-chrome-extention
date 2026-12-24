/**
 * Smart Translator - Seitenübersetzung bedienen
 *
 * Verbindet Knöpfe, Anzeige und Einstellungen mit der Sitzung der Seite (page-session.js): starten, umschalten,
 * fortsetzen, beim Weiterklicken weitermachen.
 */

(function () {
  'use strict';

  if (window.__swtPageControlLoaded || typeof SmartTranslator === 'undefined') return;
  window.__swtPageControlLoaded = true;

  const QUIET_MS = 400;             // so lange ruhig heißt: die Seite hat sich aufgebaut
  const QUIET_MAX_MS = 4000;
  const URL_CHECK_MS = 2000;
  const STATUS_MS = 200;
  const HOVER_MS = 60;
  const OFFER_SHARE = 0.5;          // ab diesem Anteil im Speicher bietet die Seite die Übersetzung an

  const page = SmartTranslator.prototype;

  page.setupPage = async function () {
    this.session = new SWT.PageSession({
      onChange: () => this.scheduleStatus(),
      onError: (message) => {
        this.showNotification(message, 'error');
        chrome.runtime.sendMessage({ action: 'BADGE_ERROR' }).catch(() => {});
      }
    });
    this.session.setHighlight(this.settings.highlightTranslated);
    this.setupHover();
    this.watchAddress();
    await this.waitForPage();
    await this.greetPage();
  };

  /** Nach dem Laden oder Weiterklicken: weitermachen, aus dem Speicher laden oder anbieten */
  page.greetPage = async function () {
    if (this.session.active || !chrome.runtime?.id) return;
    const address = this.lastAddress;
    const { follow } = this.settings.followMode === 'off' ? {} : await this.sendMessageSafe({ action: 'FOLLOW_GET' });
    if (follow) {
      this.wantsTranslation = follow.translate;
      return void await this.startPage({ translate: follow.translate && this.settings.followMode === 'auto', quiet: true });
    }
    if (this.settings.autoLoadCache) {
      const loaded = await this.startPage({ translate: false, quiet: true });
      const { done, total } = this.session.status;
      // Ein paar gemeinsame Wörter machen noch keine übersetzte Website; erst ab hier geht es beim Weiterklicken weiter
      if (loaded && done >= total * OFFER_SHARE) this.follow({ translate: true });
      return;
    }
    const share = await this.session.probe(this.settings);
    if (share >= OFFER_SHARE && address === this.lastAddress && !this.session.active) this.showOffer();
  };

  /**
   * @param {{ translate: boolean, quiet?: boolean }} options translate false: nur, was im Speicher steht;
   *   quiet: ohne Meldungen, weil niemand geklickt hat
   */
  page.startPage = async function ({ translate, quiet = false }) {
    this.hideOffer();
    this._announce = !quiet;
    this._startedAt = Date.now();
    if (!quiet) this.showProgress(true);
    const outcome = await this.session.start({ settings: this.settings, translate });
    if (outcome !== 'started') {
      this.showProgress(false);
      if (!quiet) this.showNotification(chrome.i18n.getMessage(outcome === 'empty' ? 'msgNothingToTranslate' : 'msgSameLanguage'), 'info');
      this.notifyStatusChange();
      return false;
    }
    const { done } = this.session.status;
    if (!translate && !done) {
      this.session.end();
      if (!quiet) this.showNotification(chrome.i18n.getMessage('msgNothingCached'), 'info');
      return false;
    }
    if (!quiet) this.follow({ translate: true });
    this.scheduleStatus();
    return true;
  };

  page.translatePage = async function (mode = 'replace') {
    const { session } = this;
    if (!session.active) return this.startPage({ translate: true });
    this._announce = true;
    this._startedAt = Date.now();
    if (mode === 'continue' && session.mayTranslate) session.wholePage = true;
    session.mayTranslate = true;
    session.error = '';
    if (session.view === 'original') session.show('translation');
    session.pause(false);
    this.follow({ translate: true });
  };

  page.showView = function (view) {
    if (!this.session.active) return;
    this.session.show(view);
    this.follow(view === 'translation' ? { translate: this.wantsTranslation } : null);
  };

  page.toggleTranslation = function () { this.showView(this.session.view === 'original' ? 'translation' : 'original'); };

  /** Vom Menschen angehalten: gilt auch für die nächsten Seiten, bis er wieder übersetzt */
  page.stopTranslation = function () {
    this.session.stop();
    this.follow({ translate: false });
  };

  /**
   * Merkt sich, was auf den nächsten Seiten gilt. Das ist der Wunsch des Menschen, nicht der Stand der Sitzung: eine
   * Störung oder ein Start aus dem Speicher ändert ihn nicht.
   */
  page.follow = function (follow) {
    if (follow) this.wantsTranslation = follow.translate;
    chrome.runtime.sendMessage({ action: 'FOLLOW_SET', follow }).catch(() => {});
  };

  // === Anzeige ===

  page.scheduleStatus = function () {
    this._statusTimer ??= setTimeout(() => { this._statusTimer = null; this.showStatus(); }, STATUS_MS);
  };

  page.showStatus = function () {
    const status = this.session.status;
    const busy = status.working || status.paused;
    if (busy && this._announce) {
      this.showProgress(true);
      this.updateProgressMeta(this.settings.apiType, this.session.direction?.von || 'auto', this.settings.targetLang, this.settings.lmStudioContext);
      this.updateProgress(status.done, status.done + status.ahead, status.counts);
    } else if (this.progressOverlay) {
      this.showProgress(false);
      if (this._announce && status.active && !status.error) {
        this.showNotification(chrome.i18n.getMessage('msgPageDone', [String(status.done), String(status.counts.cache)]), 'success');
        chrome.runtime.sendMessage({ action: 'BADGE_COMPLETE' }).catch(() => {});
      }
      this._announce = false;
    }
    this.notifyStatusChange();
  };

  page.pageInfo = function () {
    const status = this.session?.status;
    if (!status) return { isTranslated: false, isTranslating: false, translatedCount: 0, remaining: 0 };
    return {
      isActive: status.active,
      isTranslating: status.active && status.working,
      isTranslated: status.active && !status.working && status.missing === 0,
      showsOriginal: status.active && status.view === 'original',
      translatedCount: status.active ? status.done : 0,
      remaining: status.active ? status.missing : 0,
      failed: status.failed,
      counts: status.counts,
      error: status.error,
      cacheAvailable: !!this.offer,
      apiType: this.settings.apiType
    };
  };

  page.showOffer = function () {
    if (this.offer) return;
    const offer = document.createElement('div');
    offer.className = 'swt-ui swt-cache-indicator';
    offer.innerHTML = `${SWT.Icons.svg('translate')}<span></span>`;
    offer.querySelector('span').textContent = chrome.i18n.getMessage('msgOffer');
    offer.addEventListener('click', () => this.startPage({ translate: this.settings.followMode !== 'cache' }));
    document.body.appendChild(offer);
    this.offer = offer;
    requestAnimationFrame(() => offer.classList.add('swt-visible'));
    setTimeout(() => offer.classList.remove('swt-visible'), 10000);
    this.notifyStatusChange();
  };

  page.hideOffer = function () {
    this.offer?.remove();
    this.offer = null;
  };

  // === Original beim Überfahren ===

  page.setupHover = function () {
    let last = 0;
    document.addEventListener('mousemove', (e) => {
      if (!this.session.active || this.settings.showOriginalInTooltip === false) return;
      const now = Date.now();
      if (now - last < HOVER_MS) return;
      last = now;
      const text = textAt(e.clientX, e.clientY);
      const found = text && this.session.originalAt(text);
      if (found?.segment === this._hovered) return;
      this._hovered = found?.segment ?? null;
      this.hideOriginalTooltip();
      if (found) this.showOriginalTooltip(found.segment.box(), found.text);
    }, { passive: true });
    document.addEventListener('scroll', () => { this._hovered = null; this.hideOriginalTooltip(); }, { capture: true, passive: true });
  };

  /** Der Textknoten unter dem Zeiger, nur wenn der Zeiger wirklich auf ihm steht */
  function textAt(x, y) {
    const place = document.caretPositionFromPoint?.(x, y);
    const node = place?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer;
    if (node?.nodeType !== 3) return null;
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) ? node : null;
  }

  page.showOriginalTooltip = function (box, original) {
    if (!box) return;
    const tooltip = document.createElement('div');
    tooltip.className = 'swt-ui swt-original-tooltip';
    tooltip.textContent = original;
    document.body.appendChild(tooltip);
    const size = tooltip.getBoundingClientRect();
    const above = box.top - size.height - 8;
    tooltip.style.left = `${Math.max(8, Math.min(box.left, innerWidth - size.width - 8))}px`;
    tooltip.style.top = `${above >= 8 ? above : Math.min(box.bottom + 8, innerHeight - size.height - 8)}px`;
    this._originalTooltip = tooltip;
    requestAnimationFrame(() => tooltip.classList.add('swt-visible'));
  };

  page.hideOriginalTooltip = function () {
    this._originalTooltip?.remove();
    this._originalTooltip = null;
  };

  // === Weiterklicken ===

  /** Bemerkt Seitenwechsel ohne Neuladen */
  page.watchAddress = function () {
    this.lastAddress = addressOf();
    const check = () => {
      if (!chrome.runtime?.id) return clearInterval(timer);
      const address = addressOf();
      if (address === this.lastAddress) return;
      this.lastAddress = address;
      this.onAddressChange();
    };
    const timer = setInterval(check, URL_CHECK_MS);
    window.navigation?.addEventListener('currententrychange', check);
    window.addEventListener('popstate', check);
  };

  page.onAddressChange = async function () {
    this.hideOffer();
    if (this.session.active) {
      if (this.settings.followMode === 'off' || this.session.view === 'original') this.session.end();
      else if (this.settings.followMode === 'cache') this.session.mayTranslate = false;
      else if (this.wantsTranslation) this.session.resume();
      if (this.session.active) return this.scheduleStatus();
    }
    await this.waitForPage();
    await this.greetPage();
  };

  const addressOf = () => location.href.split('#')[0];

  /** Wartet, bis die Seite geladen ist und sich nicht mehr umbaut; vorher stört jede Änderung ihren Aufbau */
  page.waitForPage = async function () {
    const until = Date.now() + QUIET_MAX_MS;
    if (document.readyState !== 'complete') {
      await Promise.race([new Promise((r) => addEventListener('load', r, { once: true })), new Promise((r) => setTimeout(r, QUIET_MAX_MS))]);
    }
    await new Promise((resolve) => {
      let quiet;
      const finish = () => { observer.disconnect(); clearTimeout(quiet); clearTimeout(limit); resolve(); };
      const wait = () => { clearTimeout(quiet); quiet = setTimeout(finish, QUIET_MS); };
      const observer = new MutationObserver(wait);
      const limit = setTimeout(finish, Math.max(QUIET_MS, until - Date.now()));
      observer.observe(document.documentElement, { childList: true, subtree: true });
      wait();
    });
  };
})();
