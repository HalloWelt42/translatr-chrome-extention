/**
 * Smart Translator - Ein Abschnitt der Seite, der als Ganzes übersetzt wird
 *
 * Ein Abschnitt ist eine Folge benachbarter Knoten in einem Block, etwa ein Satz mit Verweisen und Fettschrift. Zur
 * Übersetzung geht er als ein Text; Elemente darin werden zu Marken: <x1>Verweis</x1>, Unübersetzbares zu ⟦2⟧.
 *
 * Zurückgeschrieben wird nur in die vorhandenen Textknoten. Hüllen gibt es nicht: Seiten mit eigenem Aufbau (Svelte,
 * React) halten Verweise auf ihre Knoten und gingen sonst kaputt. Stellt die Übersetzung Elemente um, wandern sie nur
 * innerhalb ihres Elternteils, und zurück geht es genau in die alte Folge.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};

  const LETTER = /\p{L}/u;
  const MARK = /<x(\d+)>|<\/x(\d+)>|⟦(\d+)⟧/g;
  const MAX_CODE = 60;

  const isText = (node) => node.nodeType === 3;
  const isElement = (node) => node.nodeType === 1;
  const hasLetters = (node) => LETTER.test(node.textContent);

  class Segment {
    /**
     * @param {Element} container Elternteil der Knoten
     * @param {Node[]} nodes benachbarte Knoten in ihrer Folge
     * @param {{ kindOf, lines?, raw?, section? }} options kindOf(element) nennt die Art eines Elements,
     *   lines { width, first, rest }: Zeilen aus reinem Text, raw: Zeilenumbrüche tragen Bedeutung
     */
    constructor(container, nodes, { kindOf, lines = null, raw = false, section = '' }) {
      this.container = container;
      this.nodes = nodes;
      this.lines = lines;
      this.section = section;
      this.format = raw ? 'vorformatiert' : 'fliesstext';
      this.showing = 'original';
      this.translation = null;
      this._plan = null;
      this._marks = new Map();        // Nummer -> { nr, el, inner, parent, fixed }
      this._kindOf = kindOf;
      this.text = this._serialize(nodes, 0).trim();
      this.texts = this._textNodes(nodes);
      this._original = new Map(this.texts.map((t) => [t, t.data]));
    }

    get key() { return `${this.format}\n${this.text}`; }
    get hasMarks() { return this._marks.size > 0; }

    // === Aus der Seite lesen ===

    _serialize(nodes, parent) {
      return nodes.map((node) => {
        if (isText(node)) return this._clean(node.data);
        if (!isElement(node)) return '';
        const kind = this._kindOf(node);
        if (kind === 'ignore') return '';
        const mark = { nr: this._marks.size + 1, el: node, inner: this._innermost(node), parent, fixed: true };
        this._marks.set(mark.nr, mark);
        if (kind === 'code' && node.textContent.length <= MAX_CODE && !/[\n⟦⟧]/.test(node.textContent)) {
          return `<x${mark.nr}>${node.textContent}</x${mark.nr}>`;
        }
        if (kind !== 'inline' || !hasLetters(node)) return `⟦${mark.nr}⟧`;
        mark.fixed = false;
        return `<x${mark.nr}>${this._serialize([...mark.inner.childNodes], mark.nr)}</x${mark.nr}>`;
      }).join('');
    }

    _clean(text) {
      if (this.format === 'vorformatiert') return text;
      return this.lines ? SWT.PlainText.join(text) : text.replace(/[\s\u00a0]+/g, ' ');
    }

    /** <a><span>Text</span></a> bekommt eine Marke, nicht zwei */
    _innermost(el) {
      let inner = el;
      for (;;) {
        const inside = [...inner.childNodes].filter((n) => isElement(n) || (isText(n) && n.data.trim()));
        if (inside.length !== 1 || !isElement(inside[0]) || this._kindOf(inside[0]) !== 'inline') return inner;
        inner = inside[0];
      }
    }

    _textNodes(nodes) {
      const found = [];
      for (const node of nodes) {
        if (isText(node)) found.push(node);
        else if (isElement(node)) {
          const mark = [...this._marks.values()].find((m) => m.el === node);
          if (mark && !mark.fixed) found.push(...this._textNodes([...mark.inner.childNodes]));
        }
      }
      return found;
    }

    // === Übersetzung einsetzen ===

    /** @returns {boolean} false: die Marken passen nicht, der Abschnitt bleibt im Original */
    apply(translation) {
      const tree = this._parse(translation);
      if (!tree) return false;
      if (this.showing === 'translation') this.show('original');
      const levels = [];
      this._planLevel(this.container, this.nodes, tree.items, levels);
      this._frame(levels);
      this._plan = levels;
      this.translation = translation;
      this.show('translation');
      return true;
    }

    /** Liest die Marken; jede muss genau einmal und unter demselben Elternteil stehen */
    _parse(translation) {
      const top = { nr: 0, items: [''] };
      const stack = [top];
      const seen = new Set();
      let at = 0;
      const text = (piece) => {
        const items = stack[stack.length - 1].items;
        items[items.length - 1] += piece;
      };
      for (const m of translation.matchAll(MARK)) {
        text(translation.slice(at, m.index));
        at = m.index + m[0].length;
        const nr = Number(m[1] ?? m[2] ?? m[3]);
        const here = stack[stack.length - 1];
        if (m[2]) {
          if (here.nr !== nr) return null;
          stack.pop();
          continue;
        }
        const mark = this._marks.get(nr);
        if (!mark || seen.has(nr) || mark.parent !== here.nr) return null;
        seen.add(nr);
        const entry = { nr, items: [''] };
        here.items.push(entry, '');
        if (m[1]) stack.push(entry);
      }
      text(translation.slice(at));
      return stack.length === 1 && seen.size === this._marks.size ? top : null;
    }

    /**
     * Eine Ebene: Texte stehen in Lücken zwischen den Marken. Bleibt die Folge der Marken gleich, ändert sich nur der
     * Text in den Lücken.
     */
    _planLevel(container, nodes, items, levels) {
      const marks = new Map([...this._marks.values()].map((m) => [m.el, m]));
      const gaps = [[]];
      for (const node of nodes) {
        if (marks.has(node)) gaps.push([]);
        else gaps[gaps.length - 1].push(node);
      }
      const level = { container, original: [...nodes], translated: [], created: [], texts: [] };
      levels.push(level);
      items.forEach((item, i) => {
        if (i % 2) {
          const mark = this._marks.get(item.nr);
          level.translated.push(mark.el);
          level.texts.push(mark.fixed
            ? { fixed: mark.el.textContent }
            : { level: this._planLevel(mark.inner, [...mark.inner.childNodes], item.items, levels) });
          return;
        }
        const gap = gaps[i / 2];
        const holders = gap.filter(isText);
        if (!holders.length && item) {
          const made = container.ownerDocument.createTextNode('');
          level.created.push(made);
          gap.push(made);
          holders.push(made);
        }
        holders.forEach((node, n) => level.texts.push({ node, text: n === 0 ? item : '' }));
        level.translated.push(...gap);
      });
      return level;
    }

    /** Ränder des Originals erhalten und reinen Text wieder umbrechen */
    _frame(levels) {
      const leaves = [];
      const collect = (level) => level.texts.forEach((t) => (t.level ? collect(t.level) : leaves.push(t)));
      collect(levels[0]);
      const texts = leaves.filter((l) => l.node);
      if (this.lines) {
        const wrapped = SWT.PlainText.wrap(leaves.map((l) => (l.node ? { text: l.text } : { text: l.fixed, fixed: true })), this.lines);
        leaves.forEach((l, i) => { if (l.node) l.text = wrapped[i]; });
      }
      const [first] = levels[0].texts;
      if (first.node && this._original.has(first.node)) {
        first.text = this._original.get(first.node).match(/^\s*/)[0] + first.text.trimStart();
      }
      const lastNode = this.nodes[this.nodes.length - 1];
      if (isText(lastNode)) {
        const tail = levels[0].texts.slice(levels[0].texts.findLastIndex((t) => !t.node) + 1);
        const leaf = tail.findLast((t) => t.text) ?? tail[0];
        leaf.text = leaf.text.trimEnd() + this._original.get(lastNode).match(/\s*$/)[0];
      }
      this._translated = new Map(texts.map((t) => [t.node, t.text]));
    }

    // === Umschalten ===

    show(what) {
      if (this.showing === what || !this._plan) return;
      const toTranslation = what === 'translation';
      for (const level of this._plan) {
        arrange(level.container, toTranslation ? level.translated : level.original, toTranslation ? level.original : level.translated);
        if (!toTranslation) level.created.forEach((n) => n.remove());
      }
      const values = toTranslation ? this._translated : this._original;
      for (const [node, text] of values) if (node.data !== text) node.data = text;
      this.showing = what;
    }

    /** Alle Textknoten, die der Abschnitt gerade beschreibt */
    get ownTexts() {
      return this.showing === 'translation' ? [...this._translated.keys()] : this.texts;
    }

    /** Steht noch da, was der Abschnitt hingeschrieben hat? */
    get intact() {
      const values = this.showing === 'translation' ? this._translated : this._original;
      for (const [node, text] of values) if (!node.isConnected || node.data !== text) return false;
      return true;
    }

    /** Die Seite hat etwas geändert: Unberührtes geht auf das Original zurück, Fremdes bleibt stehen */
    release() {
      if (this.showing !== 'translation') return;
      const foreign = [...this._translated].filter(([node, text]) => node.data !== text).map(([node]) => [node, node.data]);
      this.show('original');
      for (const [node, text] of foreign) node.data = text;
    }

    // === Lage ===

    get connected() { return this.nodes.some((n) => n.isConnected); }

    range() {
      const range = this.container.ownerDocument.createRange();
      const order = this.showing === 'translation' ? this._plan[0].translated : this.nodes;
      const present = order.filter((n) => n.parentNode === this.container);
      if (!present.length) return null;
      // Grenzen in den Knoten statt davor und dahinter: sonst zählt der Browser je Stelle alle Geschwister ab, bei
      // großen Textdateien Tausende (gemessen: 525 ms je Blättern in einem RFC mit 600 Seiten)
      const last = present[present.length - 1];
      range.setStart(present[0], 0);
      range.setEnd(last, isText(last) ? last.data.length : last.childNodes.length);
      return range;
    }

    /** Lage im Fenster; null, wenn nichts zu sehen ist (ausgeblendet) */
    box() {
      const box = this.range()?.getBoundingClientRect();
      return box && (box.width || box.height) ? box : null;
    }
  }

  /** Bringt Geschwister in die gewünschte Folge und rührt nur an, was falsch steht */
  function arrange(container, wanted, present) {
    const inPlace = present.filter((n) => n.parentNode === container);
    if (!inPlace.length) return;
    let next = inPlace[inPlace.length - 1].nextSibling;
    for (let i = wanted.length - 1; i >= 0; i--) {
      const node = wanted[i];
      if (node.parentNode !== container || node.nextSibling !== next) container.insertBefore(node, next);
      next = node;
    }
  }

  SWT.Segment = Segment;
})(globalThis);
