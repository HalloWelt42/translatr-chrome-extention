/**
 * Smart Translator - Übersetzung einer Seite
 *
 * Hält die Abschnitte der Seite, fragt zuerst den gemeinsamen Speicher und lässt nur Fehlendes übersetzen: was zu
 * sehen ist zuerst, beim Blättern das Nächste. Baut die Seite sich um (Weiterklicken ohne Neuladen, Nachladen), sieht
 * die Sitzung nur die geänderten Stellen neu durch.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};

  const LOOKUP_TEXTS = 1000;        // je Anfrage an den Speicher
  // Je Auftrag an die KI. Bei rund 40 Token je Sekunde steht so nach wenigen Sekunden etwas da; größere Aufträge
  // rechnen kaum schneller, zeigen aber erst nach 20 s und mehr das erste Ergebnis (gemessen am 24.12.2026)
  const WINDOW_CHARS = 800;
  const WINDOW_TEXTS = 20;
  const WINDOWS_AT_ONCE = 3;        // zwei rechnen, einer steht bereit
  const SCREENS_AHEAD = 2.5;        // so weit voraus übersetzt "beim Blättern"
  const SCREENS_BEHIND = 0.5;
  const BESIDE = 'nav, aside, header, footer, [role="navigation"]';
  const SETTLE_MS = 250;            // Ruhe nach einer Änderung der Seite, bevor neu gelesen wird
  const SETTLE_MAX_MS = 1200;
  const SCROLL_MS = 150;
  const OPENED_MS = 400;            // nach Klick, Taste oder Überfahren: vielleicht ging ein Menü auf
  const OPENING = ['click', 'keyup', 'pointerover'];
  const MAX_REWRITES = 8;           // so oft darf eine Stelle umgeschrieben werden, dann bleibt sie in Ruhe
  const SAMPLE_CHARS = 3000;
  const HIGHLIGHT = 'swt-translated';

  /** Gleicher Text an mehreren Stellen: eine Übersetzung */
  class Unit {
    constructor(segment) {
      this.key = segment.key;
      this.text = segment.text;
      this.format = segment.format;
      this.section = segment.section;
      this.beside = !!segment.container.closest(BESIDE);
      this.segments = new Set([segment]);
      this.state = 'new';           // new, missing, asked, done, failed
      this.translation = null;
    }
  }

  class PageSession {
    /**
     * @param {{ onChange: () => void, onError: (message: string) => void }} events
     */
    constructor(events) {
      this.events = events;
      this.connection = new SWT.Connection();
      this.units = new Map();
      this.active = false;
      this.view = 'original';
      this.paused = false;
      this.mayTranslate = false;
      this.highlight = false;
      this.counts = { cache: 0, fresh: 0 };
      this.error = '';
      this.direction = null;
      this._running = 0;
      this._windows = new Set();    // laufende Aufträge an die KI: { units, abort }
      this._rewrites = new WeakMap();
      this._dirty = new Set();
      this._observer = new MutationObserver((records) => this._onMutations(records));
      this._onScroll = throttle(() => this._pump(), SCROLL_MS);
      this._onOpening = throttle(() => this._pump(), OPENED_MS);
    }

    // === Steuern ===

    /**
     * @param {{ settings: object, translate: boolean }} options translate false: nur, was im Speicher steht
     * @returns {Promise<'started'|'same-language'|'empty'>}
     */
    async start({ settings, translate }) {
      this.mayTranslate = translate;
      this.error = '';
      this.paused = false;
      this.wholePage = settings.wholePage === true;
      if (!this.scanner) {
        this.scanner = new SWT.Scanner(rulesOf(settings));
      }
      const first = this.scanner.scan(document.body);
      this._add(first);
      if (!this.units.size) return 'empty';
      const from = await this._sourceLanguage(settings);
      if (from === settings.targetLang) { this._clear(); return 'same-language'; }
      this.direction = { von: from, nach: settings.targetLang, fachgebiet: SWT.Providers.subject(settings.lmStudioContext) };
      this.active = true;
      this.view = 'translation';
      this._showAll('translation');
      this._listen(true);
      this.events.onChange();
      await this._lookup();
      this._pump();
      return 'started';
    }

    /** Wie viel dieser Seite schon im Speicher steht, ohne etwas zu ändern */
    async probe(settings) {
      const scanner = new SWT.Scanner(rulesOf(settings));
      const segments = scanner.scan(document.body).filter((s) => s.text.length > 20).slice(0, 60);
      if (!segments.length) return 0;
      this._sample = segments;
      const from = await this._sourceLanguage(settings);
      if (from === settings.targetLang) return 0;
      const texts = segments.map((s, nr) => ({ nr, text: s.text, format: s.format }));
      let hits = 0;
      await this.connection.ask('lookup', {
        direction: { von: from, nach: settings.targetLang, fachgebiet: SWT.Providers.subject(settings.lmStudioContext) }, source: null, texts
      }, (found) => { hits += found.length; });
      return hits / texts.length;
    }

    /** Zwischen Original und Übersetzung wechseln; im Original ruht die Übersetzung */
    show(view) {
      if (this.view === view || !this.direction) return;
      this.view = view;
      if (view === 'original') {
        this._listen(false);
        this._showAll('original');
      } else {
        this._showAll('translation');
        this._listen(true);
        this._rescan([document.body]);
      }
      this._paint();
      this.events.onChange();
    }

    pause(paused) {
      this.paused = paused;
      if (!paused) this._pump();
      this.events.onChange();
    }

    /**
     * Auf der nächsten Seite wieder übersetzen, auch wenn diese nur aus dem Speicher kam oder eine Störung hatte. Bestellt
     * wird erst nach dem Umbau der Seite, damit nichts mehr für die alte gerechnet wird.
     */
    resume() {
      if (this.mayTranslate) return;
      this.mayTranslate = true;
      this.error = '';
      this._dirty.add(document.body);
      this._settle();
    }

    /** Hält das Übersetzen an; was fertig ist, bleibt stehen */
    stop(error = '') {
      this.mayTranslate = false;
      this.paused = false;
      this.error = error;
      this.connection.cancelAll();
      for (const unit of this.units.values()) if (unit.state === 'asked') unit.state = 'missing';
      this.events.onChange();
    }

    /** Beendet die Übersetzung und stellt die Seite her, wie sie war */
    end() {
      this.stop();
      this._listen(false);
      this._showAll('original');
      this._clear();
      this.active = false;
      this.view = 'original';
      this._paint();
      this.events.onChange();
    }

    setHighlight(on) { this.highlight = on; this._paint(); }

    // === Auskunft ===

    get status() {
      let done = 0, missing = 0, asked = 0, failed = 0, near = 0;
      const wanted = this.active && this.mayTranslate && !this.wholePage ? this._candidates() : null;
      const nearby = wanted ? new Set(wanted) : null;
      for (const unit of this.units.values()) {
        if (unit.state === 'done') done++;
        else if (unit.state === 'failed') failed++;
        else if (unit.state === 'asked') asked++;
        else { missing++; if (nearby?.has(unit)) near++; }
      }
      const pending = asked + (nearby ? near : missing);
      return {
        active: this.active, view: this.view, paused: this.paused, error: this.error, counts: { ...this.counts },
        total: this.units.size, done, missing: missing + asked, failed,
        working: this.active && this.view === 'translation' && this.mayTranslate && (this._looking || pending > 0),
        ahead: pending
      };
    }

    originalAt(textNode) {
      const segment = this.scanner?.segmentOf(textNode);
      if (!segment || segment.showing !== 'translation') return null;
      return { segment, text: segment.text.replace(/<\/?x\d+>/g, '').replace(/⟦\d+⟧/g, '') };
    }

    // === Abschnitte ===

    _add(segments) {
      for (const segment of segments) {
        const unit = this.units.get(segment.key);
        segment.unit = segment.key;
        if (!unit) { this.units.set(segment.key, new Unit(segment)); continue; }
        unit.segments.add(segment);
        if (unit.state === 'done') this._apply(unit, segment);
      }
    }

    _clear() {
      for (const unit of this.units.values()) for (const segment of unit.segments) this.scanner.forget(segment);
      this.units.clear();
      this.counts = { cache: 0, fresh: 0 };
      this.direction = null;
      this.scanner = null;
    }

    /** Abschnitte vergessen, die es auf der Seite nicht mehr gibt; ihre Übersetzung bleibt für die Rückkehr */
    _prune() {
      for (const [key, unit] of this.units) {
        for (const segment of unit.segments) {
          if (!segment.dropped && segment.connected) continue;
          if (!segment.dropped) { segment.show('original'); this.scanner.forget(segment); }
          unit.segments.delete(segment);
        }
        if (!unit.segments.size && unit.state !== 'asked') this.units.delete(key);
      }
      // Aufträge, deren Texte alle verschwunden sind, hielten die neuen nur auf
      for (const { units, abort } of this._windows) if (units.every((u) => !u.segments.size)) abort.abort();
    }

    _apply(unit, segment) {
      if (this.view !== 'translation' || segment.dropped || segment.showing === 'translation') return;
      if (!segment.intact) return void this._dirty.add(segment.container);
      if (!segment.apply(unit.translation)) return this._split(unit, segment);
      this.scanner.remember(segment);
    }

    /** Die Übersetzung passt nicht zu den Verweisen: Satzteile einzeln nehmen */
    _split(unit, segment) {
      unit.segments.delete(segment);
      if (!segment.hasMarks) return;
      this.scanner.forget(segment);
      const parts = [];
      for (const node of segment.texts) {
        if (!/\p{L}{2}/u.test(node.data)) continue;
        const part = new SWT.Segment(node.parentNode, [node], { kindOf: this.scanner.kindOf, section: segment.section, lines: segment.lines });
        this.scanner.byText.set(node, part);
        parts.push(part);
      }
      this._add(parts);
      this._again = true;
    }

    _showAll(view) {
      this._quietly(() => {
        for (const unit of this.units.values()) {
          for (const segment of unit.segments) {
            if (view === 'original') segment.show('original');
            else if (unit.state === 'done') this._apply(unit, segment);
          }
        }
      });
    }

    // === Fragen ===

    get _source() { return { art: 'seite', adresse: location.href.split('#')[0], titel: document.title.slice(0, 900) }; }

    _texts(units) { return units.map((u, nr) => ({ nr, text: u.text, format: u.format, abschnitt: u.section })); }

    async _lookup() {
      const units = [...this.units.values()].filter((u) => u.state === 'new');
      if (!units.length || !this.direction) return;
      units.forEach((u) => { u.state = 'missing'; });
      this._looking = (this._looking || 0) + 1;
      try {
        for (let i = 0; i < units.length; i += LOOKUP_TEXTS) {
          const part = units.slice(i, i + LOOKUP_TEXTS);
          const end = await this.connection.ask('lookup', { direction: this.direction, source: this._source, texts: this._texts(part) },
            (hits) => this._receive(part, hits));
          if (end.error) { this._fail(end.error); break; }
        }
      } finally {
        this._looking--;
        this.events.onChange();
      }
      await this._followUp();
    }

    /** Nach zerlegten Sätzen die Teile gleich nachschlagen */
    async _followUp() {
      if (!this._again) return;
      this._again = false;
      await this._lookup();
    }

    _receive(units, hits) {
      if (!this.direction) return;
      this._quietly(() => {
        for (const hit of hits) {
          const unit = units[hit.nr];
          if (!unit || unit.state === 'done') continue;
          unit.state = 'done';
          unit.translation = hit.translation;
          this.counts[hit.fresh ? 'fresh' : 'cache']++;
          for (const segment of [...unit.segments]) this._apply(unit, segment);
        }
      });
      this._paint();
      this.events.onChange();
      if (this._dirty.size) this._settle();
    }

    /** Was fehlt, nach Abstand zum Sichtbaren, Menüs nach dem Haupttext; beim Blättern nur die nächsten Bildschirme */
    _candidates() {
      const height = innerHeight || 800;
      const found = [];
      for (const unit of this.units.values()) {
        if (unit.state !== 'missing') continue;
        let distance = Infinity;
        for (const segment of unit.segments) {
          const box = segment.box();
          if (!box) continue;
          distance = Math.min(distance, parked(segment, box) ? height : box.bottom < 0 ? -box.bottom * SCREENS_AHEAD / SCREENS_BEHIND : Math.max(0, box.top - height));
        }
        if (this.wholePage || distance <= height * SCREENS_AHEAD) found.push({ unit, rank: distance + (unit.beside ? height : 0) });
      }
      return found.sort((a, b) => a.rank - b.rank).map((f) => f.unit);
    }

    _pump() {
      if (!this.active || !this.mayTranslate || this.paused || this.view !== 'translation' || !this.direction) return;
      if (this._running >= WINDOWS_AT_ONCE) return;
      const waiting = this._candidates();
      while (this._running < WINDOWS_AT_ONCE && waiting.length) {
        const units = [];
        let chars = 0;
        while (waiting.length && units.length < WINDOW_TEXTS && (!units.length || chars + waiting[0].text.length <= WINDOW_CHARS)) {
          chars += waiting[0].text.length;
          units.push(waiting.shift());
        }
        this._translate(units);
      }
    }

    async _translate(units) {
      units.forEach((u) => { u.state = 'asked'; });
      const window = { units, abort: new AbortController() };
      this._windows.add(window);
      this._running++;
      this.events.onChange();
      const end = await this.connection.ask('translate', { direction: this.direction, source: this._source, texts: this._texts(units) },
        (hits) => this._receive(units, hits), window.abort.signal);
      this._windows.delete(window);
      this._running--;
      if (end.cancelled) {
        for (const unit of units) {
          if (unit.state !== 'asked') continue;
          unit.state = 'missing';
          if (!unit.segments.size) this.units.delete(unit.key);
        }
        return this._pump();
      }
      for (const { nr, reason } of end.failed) this._reject(units[nr], reason);
      for (const unit of units) if (unit.state === 'asked') unit.state = 'missing';
      if (end.error) return this._fail(end.error);
      await this._followUp();
      this._pump();
      this.events.onChange();
    }

    /** Die KI kam mit dem Satz nicht zurecht: einmal in Teilen versuchen, sonst bleibt das Original */
    _reject(unit, reason) {
      if (!unit || unit.state === 'done') return;
      unit.state = 'failed';
      unit.reason = reason;
      for (const segment of [...unit.segments]) if (segment.hasMarks) this._split(unit, segment);
      if (!unit.segments.size) this.units.delete(unit.key);
    }

    _fail(message) {
      if (this.error === message && !this.mayTranslate) return;
      this.stop(message);
      this.events.onError(message);
    }

    // === Die Seite ändert sich ===

    _listen(on) {
      this._observer.disconnect();
      removeEventListener('scroll', this._onScroll, { capture: true });
      removeEventListener('resize', this._onScroll);
      for (const type of OPENING) removeEventListener(type, this._onOpening, { capture: true });
      if (!on) return;
      this._observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      addEventListener('scroll', this._onScroll, { capture: true, passive: true });
      addEventListener('resize', this._onScroll);
      for (const type of OPENING) addEventListener(type, this._onOpening, { capture: true, passive: true });
    }

    /** Eigene Änderungen soll der Beobachter nicht melden, fremde davor nicht verlieren */
    _quietly(work) {
      this._onMutations(this._observer.takeRecords());
      work();
      this._observer.takeRecords();
    }

    _onMutations(records) {
      for (const record of records) {
        const target = record.target.nodeType === 3 ? record.target.parentElement : record.target;
        if (!target || target.closest?.('.swt-ui')) continue;
        if (record.type === 'childList' && [...record.addedNodes].every((n) => n.classList?.contains('swt-ui') || n.nodeType === 8)) {
          this._removed ||= record.removedNodes.length > 0;
          continue;
        }
        this._dirty.add(target);
      }
      if (this._dirty.size || this._removed) this._settle();
    }

    _settle() {
      const now = Date.now();
      this._firstChange ||= now;
      clearTimeout(this._timer);
      this._timer = setTimeout(() => {
        this._firstChange = 0;
        const places = [...this._dirty];
        this._dirty.clear();
        this._removed = false;
        this._rescan(places);
      }, Math.max(0, Math.min(SETTLE_MS, this._firstChange + SETTLE_MAX_MS - now)));
    }

    async _rescan(places) {
      if (!this.active || this.view !== 'translation' || !this.direction) return;
      const present = places.filter((p) => p.isConnected && !this._restless(p));
      const outer = present.filter((p) => !present.some((q) => q !== p && q.contains(p)));
      this._quietly(() => {
        this._prune();
        for (const place of outer) this._add(this.scanner.scan(place));
        this._prune();
      });
      this._paint();
      await this._lookup();
      this._pump();
      this.events.onChange();
    }

    /** Uhren und Laufschriften: Stellen, die sich dauernd ändern, bleiben in Ruhe */
    _restless(place) {
      if (place === document.body || place.childElementCount > 5) return false;
      const now = Date.now();
      const seen = (this._rewrites.get(place) || []).filter((t) => now - t < 20000);
      seen.push(now);
      this._rewrites.set(place, seen);
      return seen.length > MAX_REWRITES;
    }

    /** Markierung als Anstrich des Browsers, ohne die Seite zu verändern */
    _paint() {
      if (!globalThis.CSS?.highlights) return;
      if (!this.highlight || this.view !== 'translation') return void CSS.highlights.delete(HIGHLIGHT);
      const ranges = [];
      for (const unit of this.units.values()) {
        if (unit.state !== 'done') continue;
        for (const segment of unit.segments) if (segment.showing === 'translation') { const r = segment.range(); if (r) ranges.push(r); }
      }
      CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
    }

    // === Sprache ===

    async _sourceLanguage(settings) {
      if (settings.sourceLang && settings.sourceLang !== 'auto') return settings.sourceLang;
      const segments = this._sample || [...this.units.values()].flatMap((u) => [...u.segments]);
      this._sample = null;
      let sample = '';
      for (const segment of [...segments].sort((a, b) => b.text.length - a.text.length)) {
        sample += segment.text.replace(/<\/?x\d+>|⟦\d+⟧/g, '') + '\n';
        if (sample.length > SAMPLE_CHARS) break;
      }
      const found = await chrome.i18n.detectLanguage(sample).catch(() => null);
      const best = found?.languages?.[0];
      const page = (document.documentElement.lang || '').toLowerCase().split('-')[0];
      if (best && best.language !== 'und' && (found.isReliable || best.percentage >= 60)) return best.language.toLowerCase().split('-')[0];
      return /^[a-z]{2,3}$/.test(page) ? page : 'en';
    }
  }

  function rulesOf(settings) {
    return {
      skipCode: settings.skipCodeBlocks !== false,
      keepQuotes: settings.keepQuotes === true,
      marks: SWT.Providers.keepsMarks(settings.apiType)
    };
  }

  /** Sprunglinks liegen bis zum Fokus außerhalb der Seite; dorthin führt kein Blättern */
  function parked(segment, box) {
    if (box.bottom + scrollY > 0 && box.right + scrollX > 0) return false;
    return ['absolute', 'fixed'].includes(getComputedStyle(segment.container).position);
  }

  function throttle(work, ms) {
    let timer = null;
    return () => {
      timer ??= setTimeout(() => { timer = null; work(); }, ms);
    };
  }

  SWT.PageSession = PageSession;
})(globalThis);
