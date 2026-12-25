// Weiterblättern an echten Webseiten über die echte Leitstelle: füllt jede nächste Seite ihre Lücken von selbst (UEB-3)?
// Übersetztes bleibt im gemeinsamen Speicher, gelöscht wird hier nichts.
//   LEITSTELLE_URL=https://... LEITSTELLE_SCHLUESSEL_DATEI=~/... node tools/pruefweiter.mjs --teil hinweis|kette|schnell|halt [--ziel <ordner>] --seiten <adresse>,<adresse>,...
// Die erste Adresse wird geöffnet, zu den übrigen klickt der Prüfstand über die Verweise der Seite.
import fs from "node:fs";
import path from "node:path";
import { starte, warte } from "./pruefbrowser.mjs";

const arg = (n, vorgabe) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : vorgabe; };
const teil = arg("teil", "kette");
const seiten = arg("seiten").split(",");
const name = arg("name", `${teil}-${new URL(seiten[0]).hostname}`);
const schluessel = fs.readFileSync(process.env.LEITSTELLE_SCHLUESSEL_DATEI, "utf8").trim();
const b = await starte({ ziel: path.resolve(arg("ziel", "pruefstand/web")), schluessel, einstellungen: { apiType: "leitstelle", leitstelleUrl: process.env.LEITSTELLE_URL } });
const { ok } = b;
const kurz = (adresse) => new URL(adresse).pathname;
const s = (ms) => `${(ms / 1000).toFixed(1)} s`;

// Unabhängig vom Plugin gemessen: sichtbare Absätze, in denen noch englische Füllwörter überwiegen
const ENGLISCH = `(() => [...document.querySelectorAll('main p, main li, article p, .content p')].filter((e) => { const r = e.getBoundingClientRect(); return r.height && r.bottom > 0 && r.top < innerHeight && !e.closest('pre, .swt-ui'); })
  .map((e) => e.innerText.trim()).filter((t) => t.length > 40 && (t.match(/\\b(the|and|is|are|to|of|you|with|this|that|for)\\b/gi) || []).length > (t.match(/\\b(der|die|das|und|ist|sind|zu|von|Sie|mit|für|ein|eine|den|wird|werden|nicht)\\b/gi) || []).length).map((t) => t.slice(0, 90)))()`;
// Alle Übersetzungen der Seite, auch die außer Sicht: welche duzen, wie viele siezen
const ANREDE = `(() => { const t = [...swtInstance.session.units.values()].filter((u) => u.state === 'done' && u.segments.size && u.translation !== u.text).map((u) => u.translation); return { sie: t.filter((x) => /\\b(Sie|Ihnen|Ihre?[nmrs]?)\\b/.test(x)).length, du: t.filter((x) => /\\b([Dd]u|[Dd]ein(e[nmrs]?)?|[Dd]ir|[Dd]ich)\\b/.test(x)).map((x) => x.slice(0, 110)) }; })()`;
const zaehler = () => b.welt("({ ...swtInstance.session.counts })");

async function klickeZu(adresse) {
  const ziel = `[...document.querySelectorAll('a[href]')].find((a) => a.href.split('#')[0] === ${JSON.stringify(adresse)} && a.getClientRects().length)`;
  if (!(await b.bis(`Boolean(${ziel})`, 5000))) throw new Error(`kein Verweis auf ${adresse}`);
  await b.klick(ziel);
  if (!(await b.bis(`location.href.split('#')[0] === ${JSON.stringify(adresse)}`, 8000))) throw new Error(`nicht angekommen: ${adresse}`);
}

/** Wartet die Seite ab und prüft sie; `vorher` sind die Zähler beim Klick (ohne Neuladen zählt die Sitzung weiter) */
async function pruefe(adresse, vorher, t) {
  await b.bis("swtInstance.session?.active && swtInstance.session.status.done > 0", 15000, true);
  await warte(1000);
  const info = await b.fertig(45000);
  const dauer = Date.now() - t;
  let n = await zaehler();
  if (n.fresh >= vorher.fresh && n.cache >= vorher.cache) n = { fresh: n.fresh - vorher.fresh, cache: n.cache - vorher.cache };
  await b.bis(`!(${ENGLISCH}).length`, 1500);
  const rest = await b.werte(ENGLISCH);
  ok(`${kurz(adresse)}: Sichtbares ist deutsch`, info.translatedCount > 0 && !info.error && !info.isTranslating && !rest.length, `${n.cache} aus dem Speicher, ${n.fresh} neu, ${info.failed} gescheitert, nach ${s(dauer)}${info.error ? `, ${info.error}` : ""}${rest.length ? `, englisch: ${JSON.stringify(rest.slice(0, 3))}` : ""}`);
  const anrede = await b.welt(ANREDE);
  ok(`${kurz(adresse)}: Anrede durchgehend Sie`, !anrede.du.length, `${anrede.sie} mit Sie, ${anrede.du.length} mit du${anrede.du.length ? ` ${JSON.stringify(anrede.du.slice(0, 4))}` : ""}`);
  return n;
}

async function beginne(start = "swtInstance.translatePage(), true") {
  const t = Date.now();
  await b.gehe(seiten[0], 500);
  await b.fertig(30000);
  await b.welt(start);
  await pruefe(seiten[0], { fresh: 0, cache: 0 }, t);
}

const TEILE = {
  /** Erste Seite kommt über den Hinweis aus dem Speicher; die folgenden sind neu */
  async hinweis() {
    await beginne();
    await b.welt("swtInstance.showView('original'), true");
    await b.gehe(seiten[0]);
    ok("Hinweis erscheint", await b.bis("Boolean(document.querySelector('.swt-cache-indicator.swt-visible'))", 15000));
    await b.klick("document.querySelector('.swt-cache-indicator')");
    await pruefe(seiten[0], { fresh: 0, cache: 0 }, Date.now());
    await TEILE.folge();
  },
  /** Seite für Seite, dann nach unten blättern und im Verlauf zurück */
  async kette() {
    await beginne();
    await TEILE.folge();
    await b.werte("scrollBy({ top: innerHeight * 2.5, behavior: 'instant' }), true");
    await warte(400);
    await pruefe(seiten.at(-1), await zaehler(), Date.now());
    await b.foto(`${name}-geblaettert`);
    const vorher = await zaehler(), t = Date.now();
    await b.werte("history.back(), true");
    await b.bis(`location.href.split('#')[0] === ${JSON.stringify(seiten.at(-2))}`, 8000);
    const n = await pruefe(seiten.at(-2), vorher, t);
    ok("Zurück im Verlauf kommt aus dem Speicher", n.fresh <= 3, `${n.cache} aus dem Speicher, ${n.fresh} neu`);
  },
  async folge() {
    let neu = 0;
    for (const adresse of seiten.slice(1)) {
      const vorher = await zaehler(), t = Date.now();
      await klickeZu(adresse);
      neu += (await pruefe(adresse, vorher, t)).fresh;
      await b.foto(`${name}-${kurz(adresse).split("/").filter(Boolean).at(-1)}`);
    }
    ok("Unterwegs wurden Lücken gefüllt", neu > 0, `${neu} Texte neu`);
  },
  /** Weiter, bevor die Seite fertig ist: die letzte darf nicht auf die verlassenen warten */
  async schnell() {
    await beginne();
    const vorher = await zaehler();
    for (const adresse of seiten.slice(1, -1)) { await klickeZu(adresse); await warte(900); }
    const t = Date.now();
    await klickeZu(seiten.at(-1));
    await b.bis("swtInstance.session.status.counts.fresh > " + vorher.fresh, 30000, true);
    console.log(`      erste neue Übersetzung nach ${s(Date.now() - t)}`);
    await pruefe(seiten.at(-1), vorher, t);
    await b.foto(`${name}-ende`);
  },
  /** Wer anhält, bei dem bleibt die nächste Seite, wie sie ist, bis er wieder übersetzt */
  async halt() {
    await beginne();
    await b.welt("swtInstance.stopTranslation(), true");
    const vorher = await zaehler();
    await klickeZu(seiten[1]);
    await warte(5000);
    const n = await zaehler();
    ok("Angehalten: nächste Seite bestellt nichts Neues", n.fresh <= vorher.fresh, [vorher, n]);
    const t = Date.now();
    await b.welt("swtInstance.translatePage(), true");
    await pruefe(seiten[1], n, t);
    await klickeZu(seiten[2]);
    await pruefe(seiten[2], await zaehler(), Date.now());
  }
};

try {
  await b.groesse(1300, 850);
  await TEILE[teil]();
} catch (e) {
  ok("läuft durch", false, e.stack);
}
await b.ende();
