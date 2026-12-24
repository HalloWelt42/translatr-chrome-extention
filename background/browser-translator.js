/**
 * Smart Translator - Übersetzungsweg ohne eigene Leitstelle
 *
 * Fragt einen Modell-Läufer oder einen Übersetzungsserver unmittelbar und hebt Übersetzungen im Browser auf (IndexedDB).
 * Bietet dieselbe Schnittstelle wie TranslatorService.
 */

const BrowserStore = {
  NAME: 'swt-translations',

  _open() {
    this._db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(this.NAME, 1);
      request.onupgradeneeded = () => {
        const entries = request.result.createObjectStore('entries', { keyPath: 'id' });
        entries.createIndex('pages', 'pages', { multiEntry: true });
        request.result.createObjectStore('pages', { keyPath: 'address' }).createIndex('used', 'used');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { this._db = null; reject(request.error); };
    });
    return this._db;
  },

  /** Führt work in einem Vorgang aus und wartet, bis er geschrieben ist */
  async run(mode, work) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['entries', 'pages'], mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error);
      work(tx.objectStore('entries'), tx.objectStore('pages')).then((r) => { result = r; }, (e) => { reject(e); tx.abort(); });
    });
  },

  wait: (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }),

  async each(request, visit) {
    for (let cursor = await this.wait(request); cursor;) {
      if (visit(cursor) === false) return;
      cursor.continue();
      cursor = await this.wait(request);
    }
  }
};

const BrowserTranslator = {
  PORTION_CHARS: 2000,
  PORTION_TEXTS: 20,

  async lookup(content, { onHits }) {
    const { hits, missing } = await this._find(content);
    onHits(hits);
    return { missing, failed: [] };
  },

  async translate(content, { onHits, signal, onAlive = () => {} }) {
    const { hits, missing } = await this._find(content);
    onHits(hits);
    const settings = await loadProviderSettings();
    const open = new Set(missing);
    const failed = [];
    for (const portion of this._portions(content.texts.filter((t) => open.has(t.nr)))) {
      if (signal.aborted) throw new DOMException('abgebrochen', 'AbortError');
      onAlive();
      const answers = await this._ask(portion, content.direction, settings);
      const good = [];
      for (const text of portion) {
        const translation = answers.get(text.nr);
        open.delete(text.nr);
        if (translation?.trim() && sameMarks(text.text, translation)) good.push({ ...text, translation });
        else failed.push({ nr: text.nr, reason: chrome.i18n.getMessage('errMarks') });
      }
      if (good.length) {
        await this._keep(content, good, settings);
        onHits(good.map((g) => ({ nr: g.nr, translation: g.translation, fresh: true })));
      }
    }
    return { missing: [...open], failed };
  },

  _portions(texts) {
    const portions = [];
    let chars = 0;
    for (const text of texts) {
      const last = portions[portions.length - 1];
      if (!last || chars + text.text.length > this.PORTION_CHARS || last.length >= this.PORTION_TEXTS) {
        portions.push([]);
        chars = 0;
      }
      portions[portions.length - 1].push(text);
      chars += text.text.length;
    }
    return portions;
  },

  /** @returns {Promise<Map<number, string>>} Übersetzung je Nummer */
  async _ask(texts, direction, settings) {
    if (SWT.Providers.isLlm(settings.apiType)) return CHAT_PROVIDERS[settings.apiType].translateMany(texts, direction, settings, addTokenUsage);
    const answers = new Map();
    for (const text of texts) {
      const result = await LibreTranslateProvider.translate(text.text, direction.von, direction.nach, settings);
      if (!result.success) throw new Error(result.error);
      answers.set(text.nr, result.translatedText);
    }
    return answers;
  },

  // === Speicher ===

  async _id({ von, nach, fachgebiet }, text) {
    const data = new TextEncoder().encode([von, nach, fachgebiet, text.format, text.text].join('\u0000'));
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
  },

  async _find({ direction, source, texts }) {
    const ids = await Promise.all(texts.map((t) => this._id(direction, t)));
    const page = source?.adresse;
    return BrowserStore.run(page ? 'readwrite' : 'readonly', async (entries, pages) => {
      const found = await Promise.all(ids.map((id) => BrowserStore.wait(entries.get(id))));
      const hits = [];
      const missing = [];
      found.forEach((entry, i) => {
        if (!entry) return missing.push(texts[i].nr);
        hits.push({ nr: texts[i].nr, translation: entry.translation, fresh: false });
        if (page && !entry.pages.includes(page)) entries.put({ ...entry, pages: [...entry.pages, page] });
      });
      if (page && hits.length) this._touch(pages, source);
      return { hits, missing };
    });
  },

  async _keep({ direction, source }, good, settings) {
    const ids = await Promise.all(good.map((t) => this._id(direction, t)));
    await BrowserStore.run('readwrite', async (entries, pages) => {
      good.forEach((t, i) => entries.put({
        id: ids[i], original: t.text, translation: t.translation, section: t.abschnitt || '',
        model: SWT.Providers.translatorId(settings), pages: source ? [source.adresse] : []
      }));
      if (source) this._touch(pages, source);
    });
  },

  _touch(pages, { adresse, titel }) {
    pages.put({ address: adresse, title: titel || '', site: siteOf(adresse), used: Date.now() });
  },

  // === Übersicht und Löschen ===

  stats() {
    return BrowserStore.run('readonly', async (entries, pages) => {
      const [texts, count] = await Promise.all([BrowserStore.wait(entries.count()), BrowserStore.wait(pages.count())]);
      return { texts, pages: count, bytes: null };
    });
  },

  sites() {
    return BrowserStore.run('readonly', async (_, pages) => {
      const sites = new Map();
      for (const { site } of await BrowserStore.wait(pages.getAll())) sites.set(site, (sites.get(site) || 0) + 1);
      return [...sites].map(([site, count]) => ({ art: 'seite', site, pages: count })).sort((a, b) => b.pages - a.pages);
    });
  },

  sources({ search = '', site, after, limit = 50 } = {}) {
    const wanted = search.toLowerCase();
    return BrowserStore.run('readonly', async (entries, pages) => {
      const found = [];
      let more = null;
      const range = after ? IDBKeyRange.upperBound(after, true) : null;
      await BrowserStore.each(pages.index('used').openCursor(range, 'prev'), ({ value }) => {
        if (site !== undefined && value.site !== site) return true;
        if (wanted && !`${value.address} ${value.title}`.toLowerCase().includes(wanted)) return true;
        if (found.length === limit) { more = found[limit - 1].used; return false; }
        found.push(value);
        return true;
      });
      const counts = await Promise.all(found.map((p) => BrowserStore.wait(entries.index('pages').count(p.address))));
      return { entries: found.map((p, i) => ({ id: p.address, ...p, texts: counts[i] })), after: more };
    });
  },

  texts({ source, after, limit = 50 }) {
    return BrowserStore.run('readonly', async (entries) => {
      const all = await BrowserStore.wait(entries.index('pages').getAll(source));
      all.sort((a, b) => a.section.localeCompare(b.section));
      const from = Number(after) || 0;
      return {
        entries: all.slice(from, from + limit).map(({ id, section, original, translation }) => ({ id, section, original, translation })),
        after: from + limit < all.length ? String(from + limit) : null
      };
    });
  },

  preview(choice) {
    return BrowserStore.run('readonly', async (entries, pages) => {
      if (choice.text) return { token: choice, texts: 1, removed: 1, kept: 0 };
      const addresses = new Set(await this._addresses(pages, choice));
      let texts = 0, removed = 0;
      for (const address of addresses) {
        for (const entry of await BrowserStore.wait(entries.index('pages').getAll(address))) {
          if (choice.section !== undefined && entry.section !== choice.section) continue;
          if (entry.pages.find((p) => addresses.has(p)) !== address) continue;
          texts++;
          if (entry.pages.every((p) => addresses.has(p))) removed++;
        }
      }
      return { token: choice, texts, removed, kept: texts - removed };
    });
  },

  remove(choice) {
    return BrowserStore.run('readwrite', async (entries, pages) => {
      if (choice.text) { entries.delete(choice.text); return { removed: 1 }; }
      let removed = 0;
      for (const address of await this._addresses(pages, choice)) {
        for (const entry of await BrowserStore.wait(entries.index('pages').getAll(address))) {
          if (choice.section !== undefined && entry.section !== choice.section) continue;
          const left = entry.pages.filter((p) => p !== address);
          if (left.length) entries.put({ ...entry, pages: left });
          else { entries.delete(entry.id); removed++; }
        }
        if (choice.section === undefined) pages.delete(address);
      }
      return { removed };
    });
  },

  async _addresses(pages, { source, site }) {
    if (source) return [source];
    return (await BrowserStore.wait(pages.getAll())).filter((p) => p.site === site).map((p) => p.address);
  }
};

function siteOf(address) {
  try { return new URL(address).hostname; } catch { return ''; }
}

/** Jede Marke des Originals muss in der Übersetzung genau so oft stehen */
function sameMarks(original, translation) {
  const marks = (text) => (text.match(/<\/?x\d+>|⟦\d+⟧/g) || []).sort().join('');
  return marks(original) === marks(translation);
}
