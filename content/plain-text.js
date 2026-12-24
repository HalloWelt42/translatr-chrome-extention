/**
 * Smart Translator - Reiner Text (RFCs, .txt, Fließtext in <pre>)
 *
 * Reine Textlogik ohne DOM: zerlegt vorformatierten Text in Absätze, Überschriften, Listenpunkte und
 * Verzeichniszeilen und erkennt Zeichnungen, Tabellen und Quelltext, die unverändert bleiben.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};

  const LETTER = /\p{L}/u;
  const BULLET = /^\s*(?:[o*+•-]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s+(?=\S)/;
  const NUMBERED = /^\s*(?:Appendix\s+)?(?:[A-Z]|\d+)(?:\.\d+)*\.?\s+(?=\S)/;
  const TOC_LEADER = /\s*(?:\.\s?){3,}\s*\w*\s*$/;
  const PAGE_LINE = /\[Page \w+\]\s*$|\f/;
  const RUNNING_HEAD = /^RFC \d+\s{2,}.*\s{2,}\w+ \d{4}\s*$/;
  const DEFINITION = /^\s*[\w-]+\s+(?:=\/?|::=|:=)\s/;
  const SYMBOLS = /[|+=_/\\<>*#{}()[\];~^]|--/g;
  const GAP = /\S {3,}\S/;
  const MIN_WIDTH = 60;
  const MAX_WIDTH = 100;

  const indentOf = (line) => line.length - line.trimStart().length;
  const nonSpace = (text) => text.replace(/\s/g, '').length;

  /** Zeichnung, Tabelle oder Quelltext: Ausrichtung trägt hier die Bedeutung */
  function isDrawing(lines) {
    const text = lines.join('\n');
    const letters = (text.match(/\p{L}/gu) || []).length;
    const size = nonSpace(text) || 1;
    if (letters / size < 0.5) return true;
    if (DEFINITION.test(lines[0])) return true;
    if ((text.match(SYMBOLS) || []).length / size > 0.12) return true;
    const bodies = lines.map((l, i) => (i === 0 ? l.replace(BULLET, '') : l).trim());
    if (bodies.filter((l) => GAP.test(l)).length / lines.length >= 0.3) return true;
    if (lines.length < 3) return false;
    const indents = new Set(lines.slice(1).map(indentOf));
    return indents.size > 2 || lines.filter((l) => /[;{}]\s*$/.test(l)).length / lines.length > 0.3;
  }

  /** Zeile eines Inhaltsverzeichnisses: Nummer, Titel, Füllpunkte mit Seite */
  function tocEntry(line, from) {
    const head = line.match(NUMBERED)?.[0] ?? line.slice(0, indentOf(line));
    const tail = line.match(TOC_LEADER)?.[0] ?? '';
    const title = line.slice(head.length, line.length - tail.length).trimEnd();
    if (!LETTER.test(title)) return null;
    return { start: from + head.length, end: from + head.length + title.length, kind: 'line', first: head.length, rest: head.length };
  }

  function isToc(lines) {
    if (lines.length < 2) return TOC_LEADER.test(lines[0]);
    const hits = lines.filter((l) => TOC_LEADER.test(l) || NUMBERED.test(l)).length;
    return hits / lines.length >= 0.8 && lines.every((l) => !/[.;,]$/.test(l.replace(TOC_LEADER, '')));
  }

  /** Eine Zeilengruppe ohne Leerzeile: Verzeichnis, Zeichnung oder ein bis mehrere Absätze */
  function readGroup(group) {
    const lines = group.map((l) => l.text);
    if (lines.some((l) => PAGE_LINE.test(l) || RUNNING_HEAD.test(l))) {
      const rest = group.filter((l) => !PAGE_LINE.test(l.text) && !RUNNING_HEAD.test(l.text));
      return rest.length ? readGroup(rest) : [];
    }
    if (isToc(lines)) return group.map((l) => tocEntry(l.text, l.from)).filter(Boolean);
    const parts = [];
    for (const line of group) {
      if (!parts.length || BULLET.test(line.text)) parts.push([]);
      parts[parts.length - 1].push(line);
    }
    return parts.map(paragraph).filter(Boolean);
  }

  function paragraph(part) {
    const lines = part.map((l) => l.text);
    if (!LETTER.test(lines.join('')) || isDrawing(lines)) return null;
    const bullet = lines[0].match(BULLET)?.[0].length;
    const skip = bullet ?? indentOf(lines[0]);
    const last = part[part.length - 1];
    return {
      start: part[0].from + skip,
      end: last.from + last.text.trimEnd().length,
      kind: lines.length === 1 && indentOf(lines[0]) === 0 && lines[0].length < 80 ? 'heading' : 'prose',
      first: skip,
      rest: lines.length > 1 ? indentOf(lines[1]) : skip
    };
  }

  /**
   * @returns {{ width: number, parts: {start, end, kind, first, rest}[], share: number }}
   *   start/end als Stellen im Text, first/rest als Einzug der ersten und der weiteren Zeilen,
   *   share: Anteil der Zeichen, die Fließtext sind
   */
  function read(text) {
    const parts = [];
    let group = [];
    let width = MIN_WIDTH;
    let from = 0;
    const flush = () => { if (group.length) parts.push(...readGroup(group)); group = []; };
    for (const line of text.split('\n')) {
      if (line.trim()) group.push({ text: line.replace(/\r$/, ''), from });
      else flush();
      from += line.length + 1;
    }
    flush();
    let prose = 0;
    for (const p of parts) {
      const piece = text.slice(p.start, p.end);
      prose += nonSpace(piece);
      if (p.kind === 'prose') {
        piece.split('\n').forEach((l, i) => { width = Math.max(width, l.trimEnd().length + (i === 0 ? p.first : 0)); });
      }
    }
    return { width: Math.min(MAX_WIDTH, width), parts, share: prose / (nonSpace(text) || 1) };
  }

  /** Zeilen eines Absatzes zu einem Satz verbinden; ein Bindestrich am Zeilenende bleibt ohne Leerzeichen */
  function join(text) {
    return text.replace(/([\p{L}\d])-[ \t]*\r?\n\s*/gu, '$1-').replace(/\s+/g, ' ');
  }

  /**
   * Bricht einen Text um, der aus mehreren Stücken besteht (etwa Text, Verweis, Text).
   * Ersetzt nur Leerzeichen; feste Stücke bleiben, wie sie sind.
   * @param {{ text: string, fixed?: boolean }[]} pieces
   * @returns {string[]} die Stücke mit Zeilenumbrüchen
   */
  function wrap(pieces, { width, first, rest }) {
    if (!Number.isFinite(width)) return pieces.map((p) => p.text);
    const all = pieces.map((p) => p.text).join('');
    const owner = pieces.flatMap((p) => Array.from({ length: p.text.length }, () => !p.fixed));
    const breaks = new Set();
    let column = first;
    let space = -1;
    for (let i = 0; i < all.length; i++) {
      if (all[i] === ' ' && owner[i]) space = i;
      column++;
      if (column > width && space >= 0) {
        breaks.add(space);
        column = rest + (i - space);
        space = -1;
      }
    }
    let at = 0;
    return pieces.map((p) => {
      let out = '';
      for (const c of p.text) {
        out += breaks.has(at) ? '\n' + ' '.repeat(rest) : c;
        at += c.length;
      }
      return out;
    });
  }

  SWT.PlainText = { read, join, wrap };
})(globalThis);
