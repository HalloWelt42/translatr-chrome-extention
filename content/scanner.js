/**
 * Smart Translator - Zerlegt eine Seite in Abschnitte
 *
 * Läuft die Blöcke der Seite in ihrer Folge ab und fasst benachbarten Text mit seinen Verweisen und Auszeichnungen zu
 * einem Abschnitt zusammen. Was schon zu einem unversehrten Abschnitt gehört, bleibt unberührt: so lässt sich ein
 * Teil der Seite jederzeit neu durchsehen.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};

  const LETTER = /\p{L}/u;
  const LETTERS = /\p{L}/gu;
  const IGNORED = new Set(['script', 'style', 'template', 'link', 'meta', 'noscript', 'head', 'title']);
  const OPAQUE = new Set(['img', 'picture', 'svg', 'math', 'input', 'select', 'textarea', 'progress', 'meter', 'canvas', 'video',
    'audio', 'iframe', 'object', 'embed', 'map', 'datalist', 'wbr']);
  const CODE = new Set(['code', 'kbd', 'samp', 'var', 'tt']);
  // Zählt nur für ausgeblendete Elemente: dort nennt der Browser keine Darstellung
  const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'button', 'cite', 'code', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd',
    'label', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var']);
  // Hier gehören mehrere Elemente ohne eigenen Text dazwischen zusammen; anderswo sind es einzelne Einträge (Menüs)
  const SENTENCE = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dt', 'dd', 'figcaption', 'blockquote', 'caption']);
  const HEADING = /^h[1-6]$/;
  const CODE_CLASS = /^(highlight|hljs|prism(js)?|codehilite|syntaxhighlighter|code-?block|source-?code|prettyprint|shiki|monaco-editor|ace_editor|cm-editor|CodeMirror)$/i;
  const LANGUAGE_CLASS = /(^|\s)(language|lang|brush:?)-?\w+/;
  const ADDRESS = /^(https?:\/\/|www\.)?\S+[.@]\S+$/;
  // Bezeichner in Menüs von Anleitungen: $state, <svelte:head>, {#if ...}
  const IDENTIFIER = /^(\$[\w.]+|<[^<>\s]+>|\{[^{}]*\}|[\w.-]+\(\))$/;
  // Gehört zum Satz, auch wenn es hinter einem Verweis allein steht: (siehe <a>Abschnitt 5</a>),
  const PUNCTUATION = /[.,;:!?()[\]"'\u201e\u201c\u201d\u00ab\u00bb]/;
  const PROSE_SHARE = 0.4;
  const MAX_SECTION = 190;

  class Scanner {
    /** @param {{ skipCode: boolean, keepQuotes: boolean, marks: boolean }} rules marks: der Weg versteht Marken */
    constructor(rules) {
      this.rules = rules;
      this.byText = new WeakMap();      // Textknoten -> Abschnitt
      this._kinds = new Map();
      this.kindOf = (el) => this._kind(el);
    }

    /** @returns {Segment[]} neue Abschnitte unter `start`, in der Folge der Seite */
    scan(start) {
      this._kinds.clear();
      this._found = [];
      this._section = '';
      if (start?.isConnected && !this._insideExcluded(start)) this._enter(this._blockOf(start));
      this._kinds.clear();
      return this._found;
    }

    segmentOf(textNode) { return this.byText.get(textNode) || null; }

    forget(segment) {
      for (const node of [...segment.texts, ...segment.ownTexts]) if (this.byText.get(node) === segment) this.byText.delete(node);
    }

    /** Nach dem Einsetzen kennt der Abschnitt weitere Textknoten */
    remember(segment) {
      for (const node of segment.ownTexts) this.byText.set(node, segment);
    }

    // === Art eines Elements ===

    _kind(el) {
      let kind = this._kinds.get(el);
      if (!kind) {
        kind = this._classify(el);
        this._kinds.set(el, kind);
      }
      return kind;
    }

    _classify(el) {
      const tag = el.localName;
      if (IGNORED.has(tag)) return 'ignore';
      if (tag === 'br') return 'break';
      const display = getComputedStyle(el).display;
      const inline = display.startsWith('inline') || display.startsWith('ruby') || display === 'contents' || (display === 'none' && INLINE.has(tag));
      if (this._excluded(el, tag) || OPAQUE.has(tag)) return inline ? 'atom' : 'barrier';
      if (tag === 'pre') return this._preKind(el);
      if (this.rules.skipCode && CODE.has(tag)) return inline ? 'code' : 'barrier';
      if (!inline) return 'block';
      for (const child of el.children) if (['block', 'barrier', 'prose'].includes(this._kind(child))) return 'block';
      return 'inline';
    }

    _excluded(el, tag) {
      if (el.classList.contains('swt-ui') || el.classList.contains('notranslate') || el.getAttribute('translate') === 'no') return true;
      if (el.isContentEditable) return true;
      if (this.rules.keepQuotes && tag === 'blockquote') return true;
      return this.rules.skipCode && tag !== 'pre' && [...el.classList].some((c) => CODE_CLASS.test(c)) && !!el.querySelector('pre, code, .line');
    }

    /** Fließtext in <pre> (RFCs, Textdateien) wird gelesen, Quelltext bleibt stehen */
    _preKind(el) {
      if (LANGUAGE_CLASS.test(el.className) || [...el.classList].some((c) => CODE_CLASS.test(c)) || el.querySelector('code')) {
        return this.rules.skipCode ? 'barrier' : 'raw';
      }
      const text = el.textContent;
      const { parts, share } = SWT.PlainText.read(text);
      if (parts.length && share >= PROSE_SHARE && (text.length > 400 || document.contentType === 'text/plain')) return 'prose';
      return this.rules.skipCode ? 'barrier' : 'raw';
    }

    _insideExcluded(el) {
      for (let e = el.parentElement; e; e = e.parentElement) {
        if (e !== document.body && this._excluded(e, e.localName)) return true;
        if (e.localName === 'pre' || (this.rules.skipCode && CODE.has(e.localName))) return this._kind(e) !== 'prose';
      }
      return false;
    }

    /** Der nächste Block um ein Element, damit ein Satz nie halb gelesen wird */
    _blockOf(el) {
      let block = el;
      while (block.parentElement && block !== document.body
        && (!['block', 'prose', 'barrier'].includes(this._kind(block)) || block.parentElement.closest('pre'))) block = block.parentElement;
      return block;
    }

    // === Ablaufen ===

    _enter(el) {
      const kind = this._kind(el);
      if (kind === 'prose') return this._walkProse(el);
      if (kind === 'raw') return this._emit(el, [...el.childNodes], { raw: true });
      if (kind !== 'block' && el !== document.body) return;
      if (HEADING.test(el.localName)) this._section = this._headingOf(el);
      let run = [];
      const flush = () => { if (run.length) this._emitRun(el, run); run = []; };
      for (const node of [...el.childNodes]) {
        if (node.nodeType === 3) { run.push(node); continue; }
        if (node.nodeType !== 1) { if (run.length) run.push(node); continue; }
        const child = this._kind(node);
        if (child === 'ignore') { if (run.length) run.push(node); }
        else if (child === 'break') { if (this._endsHere(run, node)) flush(); else run.push(node); }
        else if (child === 'inline' || child === 'atom' || child === 'code') run.push(node);
        else { flush(); this._enter(node); }
      }
      flush();
    }

    /** Ein Zeilenumbruch trennt, wo ein Satz endet oder ein zweiter Umbruch folgt */
    _endsHere(run, br) {
      const before = run.map((n) => n.textContent).join('').trimEnd();
      const next = br.nextElementSibling;
      const double = next?.localName === 'br' && !(br.nextSibling?.nodeType === 3 && br.nextSibling.data.trim());
      return !before || double || /[.!?:;]["')\]]*$/.test(before);
    }

    _headingOf(el) {
      const known = [...el.childNodes].map((n) => this.byText.get(n)).find(Boolean);
      return (known ? known.text.replace(/<\/?x\d+>|⟦\d+⟧/g, '') : el.textContent).replace(/\s+/g, ' ').trim().slice(0, MAX_SECTION);
    }

    _translatable(node) {
      if (node.nodeType === 3) return LETTER.test(node.data);
      return node.nodeType === 1 && this._kind(node) === 'inline' && [...node.childNodes].some((n) => this._translatable(n));
    }

    _emitRun(container, run) {
      const isCode = (n) => n.nodeType === 1 && this._kind(n) === 'code';
      const nodes = [...run];
      const loose = (n) => !this._translatable(n) && !isCode(n) && !(n.nodeType === 3 && PUNCTUATION.test(n.data));
      while (nodes.length && loose(nodes[0])) nodes.shift();
      while (nodes.length && loose(nodes[nodes.length - 1])) nodes.pop();
      const parts = nodes.filter((n) => this._translatable(n));
      if (!parts.length) return;
      const ownText = parts.some((n) => n.nodeType === 3);
      const elements = parts.filter((n) => n.nodeType === 1);
      const code = nodes.some(isCode);
      if (!ownText && !code) {
        if (elements.length === 1) return this._emitRun(elements[0], [...elements[0].childNodes]);
        if (!SENTENCE.has(container.localName)) return elements.forEach((el) => this._emitRun(el, [...el.childNodes]));
      }
      if (!this.rules.marks && nodes.length > 1) {
        return parts.forEach((n) => (n.nodeType === 3 ? this._emit(container, [n]) : this._emitRun(n, [...n.childNodes])));
      }
      this._emit(container, nodes, { raw: this._keepsLines(container, nodes) });
    }

    /** Zeilenumbrüche im Text sind sichtbar (white-space: pre-wrap und Verwandte) */
    _keepsLines(container, nodes) {
      if (!nodes.some((n) => n.textContent.trim().includes('\n'))) return false;
      return /^(pre|break-spaces)/.test(getComputedStyle(container).whiteSpace);
    }

    _emit(container, nodes, options = {}) {
      const known = new Set();
      const visit = (n) => {
        const segment = this.byText.get(n);
        if (segment) known.add(segment);
        n.childNodes?.forEach(visit);
      };
      nodes.forEach(visit);
      if (known.size === 1) {
        const [segment] = known;
        if (segment.intact && this._covers(segment, nodes)) return;
      }
      for (const segment of known) {
        segment.release();
        this.forget(segment);
        segment.dropped = true;
      }
      const present = known.size ? nodes.filter((n) => n.parentNode === container) : nodes;
      const segment = new SWT.Segment(container, present, { kindOf: this.kindOf, section: this._section, ...options });
      const letters = (segment.text.replace(/<\/?x\d+>/g, '').match(LETTERS) || []).length;
      if (letters < 2 || IDENTIFIER.test(segment.text) || (ADDRESS.test(segment.text) && !segment.text.includes(' '))) return;
      for (const node of segment.texts) this.byText.set(node, segment);
      this._found.push(segment);
    }

    /** Alle lesbaren Texte der Knoten gehören schon zu diesem Abschnitt */
    _covers(segment, nodes) {
      const own = new Set(segment.ownTexts);
      const check = (n) => (n.nodeType === 3
        ? own.has(n) || !LETTER.test(n.data)
        : n.nodeType !== 1 || this._kind(n) !== 'inline' || [...n.childNodes].every(check));
      return nodes.every(check);
    }

    // === Reiner Text ===

    _walkProse(pre) {
      if (this._hasKnown(pre)) return;
      const { width, parts } = SWT.PlainText.read(pre.textContent);
      const cursor = new Cursor(pre);
      for (const part of parts) {
        const found = cursor.cut(part.start, part.end);
        if (!found) continue;
        if (part.kind === 'heading') this._section = found.nodes.map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim().slice(0, MAX_SECTION);
        const lines = { width: part.kind === 'line' ? Infinity : width, first: part.first, rest: part.rest };
        if (this.rules.marks || found.nodes.length === 1) this._emit(found.container, found.nodes, { lines });
        else found.nodes.filter((n) => n.nodeType === 3 && LETTER.test(n.data)).forEach((n) => this._emit(found.container, [n], { lines }));
      }
    }

    _hasKnown(pre) {
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) if (this.byText.get(walker.currentNode)?.intact) return true;
      return false;
    }
  }

  const size = (node) => (node.nodeType === 3 || node.nodeType === 1 ? node.textContent.length : 0);

  /**
   * Schneidet Textstellen aus einem Element heraus, von vorn nach hinten. Textknoten werden dafür geteilt, was an der
   * Darstellung nichts ändert.
   */
  class Cursor {
    constructor(container, from = 0) {
      this.container = container;
      this.node = container.firstChild;
      this.at = from;
    }

    /** @returns {{ container, nodes } | null} null: die Stelle beginnt oder endet mitten in einem Element */
    cut(start, end) {
      while (this.node && this.at + size(this.node) <= start) this._next();
      if (!this.node) return null;
      if (this.at < start) {
        if (this.node.nodeType !== 3) return this._inside(start, end);
        this.node.splitText(start - this.at);
        this._next();
      } else if (this.node.nodeType === 1 && this.at + size(this.node) > end) {
        return this._inside(start, end);
      }
      const nodes = [];
      while (this.node && this.at < end) {
        if (this.at + size(this.node) > end) {
          if (this.node.nodeType !== 3) return null;
          this.node.splitText(end - this.at);
        }
        nodes.push(this.node);
        this._next();
      }
      return { container: this.container, nodes };
    }

    _inside(start, end) {
      if (this.at + size(this.node) < end) return null;
      if (this.inner?.container !== this.node) this.inner = new Cursor(this.node, this.at);
      return this.inner.cut(start, end);
    }

    _next() {
      this.at += size(this.node);
      this.node = this.node.nextSibling;
    }
  }

  SWT.Scanner = Scanner;
})(globalThis);
