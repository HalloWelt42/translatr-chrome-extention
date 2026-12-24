/**
 * Smart Translator - Übersicht des Speichers (Reiter Cache)
 *
 * Drei Ebenen in einer Liste: Domains, Seiten einer Domain, Texte einer Seite. Jede lädt beim Rollen nach. Löschen geht
 * auf jeder Ebene über denselben Knopf (hold-button.js); was verschwindet, sagt vorher der Dienst.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};
  const PORTION = 50;
  const SEARCH_MS = 250;
  const t = (key, args) => chrome.i18n.getMessage(key, args);
  const amount = (one, many, n) => (n === 1 ? t(one) : t(many, [count(n)]));
  const count = (n) => (n ?? 0).toLocaleString(chrome.i18n.getUILanguage());

  async function ask(question, content) {
    const answer = await chrome.runtime.sendMessage({ action: 'MEMORY', ask: question, with: content });
    if (!answer?.success) throw new Error(answer?.error || t('errGeneric'));
    return answer.result;
  }

  class MemoryView {
    constructor(area) {
      this.area = area;
      this.el = Object.fromEntries([...area.querySelectorAll('[data-memory]')].map((el) => [el.dataset.memory, el]));
      this.path = [];                 // [{ level: 'pages', site, art, name }, { level: 'texts', source, name, address }]
      this.previews = new WeakMap();  // Knopf -> Versprechen der Vorschau
      this._run = 0;
      this.el.back.addEventListener('click', () => { this.path.pop(); this.open(); });
      this.el.refresh.addEventListener('click', () => this.show());
      this.el.search.addEventListener('input', () => {
        clearTimeout(this._typing);
        this._typing = setTimeout(() => this.open(), SEARCH_MS);
      });
      this.el.list.addEventListener('click', (e) => {
        const row = e.target.closest('.memory-row[data-open]');
        if (row && !e.target.closest('a')) this._enter(row.entry);
      });
      this.el.list.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.matches('.memory-row[data-open]')) this._enter(e.target.entry);
      });
      this.el.pageOpen.addEventListener('click', () => { if (this.page) this._enter({ level: 'texts', source: this.page.id, name: this.page.title || this.page.address, address: this.page.address }); });
      new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) this._more(); }, { root: this.el.list, rootMargin: '300px' }).observe(this.el.end);
      SWT.holdButtons(area, { onPreview: (btn) => this._preview(btn), onLeave: () => this._hint(''), onHeld: (btn) => this._remove(btn) });
    }

    /** Reiter geöffnet, aufgefrischt oder anderer Tab: alles neu */
    async show() {
      await Promise.all([this._stats(), this._thisPage(), this.open()]);
    }

    async _stats() {
      try {
        const { texts, pages, bytes } = await ask('stats');
        this.el.texts.textContent = count(texts);
        this.el.pages.textContent = count(pages);
        this.el.size.textContent = bytes === null ? '-' : SWT.Utils.formatBytes(bytes);
      } catch { /* die Liste nennt den Grund */ }
    }

    /** Die Seite im vorderen Tab, falls von ihr etwas gespeichert ist */
    async _thisPage() {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const address = /^https?:/.test(tab?.url || '') ? tab.url.split('#')[0] : '';
      let page = null;
      if (address) {
        const found = await ask('sources', { search: address, limit: 20 }).catch(() => null);
        page = found?.entries.find((e) => e.address === address) || null;
      }
      this.page = page;
      this.el.pageName.textContent = page ? page.title || page.address : address || '-';
      this.el.pageTexts.textContent = page ? amount('memText', 'memTexts', page.texts) : t('memNothingHere');
      this.el.pageOpen.disabled = !page;
      this.el.pageDelete.disabled = !page;
      this.el.pageDelete.choice = page && { source: page.id };
    }

    // === Ebenen ===

    _enter(entry) { this.path.push(entry); this.el.search.value = ''; this.open(); }

    open() {
      const here = this.path[this.path.length - 1];
      this.el.back.disabled = !here;
      this.el.title.textContent = here ? here.name : t('memDomains');
      this.el.title.title = here?.address || here?.name || '';
      this.el.search.disabled = here?.level === 'texts';
      this.el.levelDelete.disabled = !here;
      this.el.levelDelete.choice = here && (here.level === 'texts' ? { source: here.source } : { site: here.site, art: here.art });
      this._run++;
      this._after = undefined;
      this._loading = false;
      this._section = null;
      this._fresh = true;
      return this._more();
    }

    /** Der nächste Teil der Ebene; die alte Liste bleibt stehen, bis der erste Teil da ist */
    async _more() {
      if (this._loading || this._after === null) return;
      this._loading = true;
      const run = this._run;
      try {
        const { rows, after } = await this._load(this._after);
        if (run !== this._run) return;
        if (this._fresh) this._clear();
        this._after = after;
        this.el.end.before(...rows);
        if (!rows.length && !this.el.list.querySelector('.memory-row')) this._message(t(this.el.search.value ? 'memNothingFound' : 'spCacheEmpty'));
      } catch (e) {
        if (run !== this._run) return;
        this._clear();
        this._after = null;
        this._message(e.message);
      } finally {
        if (run === this._run) this._loading = false;
      }
      // Kurze Teile füllen die Fläche nicht; der Beobachter meldet sich dann kein zweites Mal
      if (run === this._run && this._after && this.el.end.getBoundingClientRect().top < this.el.list.getBoundingClientRect().bottom + 300) this._more();
    }

    _clear() {
      this._fresh = false;
      while (this.el.list.firstChild !== this.el.end) this.el.list.firstChild.remove();
      this.el.list.scrollTop = 0;
    }

    _message(text) {
      const p = document.createElement('p');
      p.className = 'cache-empty';
      p.textContent = text;
      this.el.end.before(p);
    }

    async _load(after) {
      const here = this.path[this.path.length - 1];
      const search = this.el.search.value.trim();
      if (here?.level === 'texts') {
        const list = await ask('texts', { source: here.source, after, limit: PORTION });
        return { rows: list.entries.flatMap((e) => this._textRows(e, here.source)), after: list.after };
      }
      if (here || search) {
        const list = await ask('sources', { search, site: here?.site, art: here?.art, after, limit: PORTION });
        return { rows: list.entries.map((e) => this._pageRow(e, !here)), after: list.after };
      }
      const sites = await ask('sites');
      return { rows: sites.map((s) => this._siteRow(s)), after: null };
    }

    // === Zeilen ===

    _row({ title, detail, open, choice, address }) {
      const row = document.createElement('div');
      row.className = 'memory-row';
      row.dataset.holdSurface = '';
      if (open) { row.entry = open; row.dataset.open = ''; row.tabIndex = 0; }
      const main = document.createElement('div');
      main.className = 'memory-main';
      const name = document.createElement('div');
      name.className = 'memory-name';
      name.textContent = title;
      name.title = address || title;
      const more = document.createElement('div');
      more.className = 'memory-detail';
      more.textContent = detail;
      more.title = detail;
      main.append(name, more);
      row.append(main);
      if (address && /^https?:/.test(address)) {
        const link = document.createElement('a');
        link.href = address;
        link.target = '_blank';
        link.className = 'memory-icon';
        link.title = t('memOpenPage');
        link.innerHTML = SWT.Icons.svg('document');
        row.append(link);
      }
      row.append(this._deleteButton(choice));
      return row;
    }

    _deleteButton(choice) {
      const btn = document.createElement('button');
      btn.className = 'memory-icon memory-delete';
      btn.dataset.hold = '';
      btn.choice = choice;
      btn.title = t('memHold');
      btn.innerHTML = SWT.Icons.svg('trash');
      return btn;
    }

    _siteRow({ site, art, pages }) {
      const name = site || t('memTextField');
      return this._row({ title: name, detail: amount('memPage', 'memPages', pages), choice: { site, art }, open: { level: 'pages', site, art, name } });
    }

    _pageRow({ id, site, address, title, texts }, withSite) {
      let place = address;
      try { const u = new URL(address); place = (withSite ? u.hostname : '') + u.pathname + u.search; } catch { /* Textfeld */ }
      const name = title || place;
      return this._row({ title: name, detail: `${amount('memText', 'memTexts', texts)} · ${place}`, address, choice: { source: id }, open: { level: 'texts', source: id, name, address } });
    }

    _textRows({ id, section, original, translation }, source) {
      const plain = (s) => s.replace(/<\/?x\d+>/g, '').replace(/⟦\d+⟧/g, '');
      const rows = [];
      if (section !== this._section) {
        this._section = section;
        if (section) {
          const head = document.createElement('div');
          head.className = 'memory-section';
          head.dataset.holdSurface = '';
          const name = document.createElement('span');
          name.textContent = section;
          name.title = section;
          head.append(name, this._deleteButton({ source, section }));
          rows.push(head);
        }
      }
      rows.push(this._row({ title: plain(translation), detail: plain(original), choice: { text: id } }));
      return rows;
    }

    // === Löschen ===

    async _preview(btn) {
      const pending = ask('preview', btn.choice);
      this.previews.set(btn, pending);
      this._shown = btn;
      try {
        const { texts, removed, kept } = await pending;
        if (this._shown === btn) this._hint(kept ? t('memConsequenceKept', [count(removed), count(texts), count(kept)]) : amount('memConsequenceOne', 'memConsequence', removed));
      } catch (e) {
        if (this._shown === btn) this._hint(e.message);
      }
    }

    async _remove(btn) {
      try {
        const { token } = await this.previews.get(btn);
        const { removed } = await ask('remove', token);
        SWT.Toast.show(amount('memDeletedOne', 'memDeleted', removed));
        if (btn === this.el.levelDelete) this.path.pop();
        // An Ort und Stelle: die Zeile geht, die Liste bleibt, wo sie ist
        const row = btn.closest('.memory-row');
        if (row && !btn.closest('.memory-section')) {
          row.remove();
          await Promise.all([this._stats(), this._thisPage()]);
          if (!this.el.list.querySelector('.memory-row')) await this.open();
        } else {
          await this.show();
        }
      } catch (e) {
        SWT.Toast.show(e.message, 'error', 5000);
      }
      this._hint('');
    }

    _hint(text) {
      if (!text) this._shown = null;
      this.el.hint.textContent = text || t('memHold');
      this.el.hint.classList.toggle('active', !!text);
    }
  }

  SWT.MemoryView = MemoryView;
})(globalThis);
