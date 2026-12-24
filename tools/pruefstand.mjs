// Prüfstand gegen die Attrappe: alle Bedienwege auf eigenen Prüfseiten, ohne Netz und ohne KI.
//   node tools/pruefstand.mjs [--ziel <ordner>] [--teil artikel|app|weiter|rfc|stoerung|oberflaeche|alternativen|bedienung]
// Ohne --teil laufen alle Teile gleichzeitig, jeder mit eigenem Browser und eigener Attrappe.
import path from "node:path";
import { spawn } from "node:child_process";
import { starteAttrappe, uebersetze, SCHLUESSEL } from "./attrappe.mjs";
import { starte, warte, HIER } from "./pruefbrowser.mjs";

const arg = (n, vorgabe) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : vorgabe; };
const TEILE = {};
const teil = arg("teil");
const ziel = path.resolve(arg("ziel", path.join(HIER, "pruefstand")));
if (!teil) {
  const laeufe = ["artikel", "app", "weiter", "rfc", "stoerung", "oberflaeche", "alternativen", "bedienung"].map((t) => new Promise((fertig) => {
    const lauf = spawn(process.execPath, [process.argv[1], "--ziel", ziel, "--teil", t]);
    let aus = "";
    for (const strom of [lauf.stdout, lauf.stderr]) strom.on("data", (d) => { aus += d; });
    lauf.on("close", (code) => { console.log(`== ${t}\n${aus}`); fertig(code); });
  }));
  process.exit(Math.max(...await Promise.all(laeufe)));
}
const a = await starteAttrappe({ laufMs: 20 });
const b = await starte({ ziel, schluessel: SCHLUESSEL, einstellungen: { apiType: "leitstelle", leitstelleUrl: a.adresse } });
const { ok } = b;
const html = () => b.werte("document.body.innerHTML.replace(/<div[^>]*swt-ui[\\s\\S]*$/, '')");
const text = (wahl) => b.werte(`document.querySelector(${JSON.stringify(wahl)})?.textContent ?? null`);
const uebersetzen = () => b.welt("swtInstance.translatePage(), true");

await b.groesse(1100, 800);

TEILE.artikel = async () => {
  // -- Seite mit Sätzen, Verweisen, Quelltext ---------------------------------------------------------------------------
  await b.gehe(`${a.adresse}/artikel.html`);
  await b.fertig();
  const vorher = await html();
  ok("Farben der Seite bleiben unberührt", (await b.werte("getComputedStyle(document.body).color")) === "rgb(1, 2, 3)");
  await uebersetzen();
  await warte(700);
  await b.foto("01-uebersetzt-gerade");
  const erst = await b.fertig();
  await b.foto("02-uebersetzt");
  ok("Sichtbares übersetzt", (await text("#p1")).startsWith("Read_de the_de first_de"), await text("#p1"));
  ok("Verweise und Code bleiben Elemente", (await b.werte("document.querySelector('#p1 a').textContent + '|' + document.querySelector('#p1 code').textContent")) === "first_de chapter_de|soil.check()", await b.werte("document.querySelector('#p1').innerHTML"));
  ok("Vertauschte Marken stehen in neuer Folge", (await b.werte("[...document.querySelectorAll('#p2 a')].map((x) => x.hash).join()")) === "#b,#a", await b.werte("document.querySelector('#p2').innerHTML"));
  ok("Gescheiterter Satz kommt in Teilen", (await text("#p3")).includes("strong_de words_de"), await text("#p3"));
  ok("Gleicher Text zweimal", (await text("#p4")) === (await text("#p5")) && (await text("#p4")).endsWith("twice_de."));
  ok("Zeile mit Umbruch übersetzt", (await text("#p7")).includes("second_de line_de"), await text("#p7"));
  ok("Liste, Tabelle, Knopf, Menü", (await text("#ul")).includes("apple_de") && (await text("#t")).includes("Every_de") && (await text("#b")) === "Save_de changes_de" && (await text("#menu")).includes("Contact_de"));
  ok("Quelltext, notranslate unberührt", (await text("#code")).includes("never translate this") && (await text("#no")).startsWith("Keep this"));
  ok("Zitat und Hinweiskasten übersetzt, Code darin bleibt", (await text("#q")).includes("quoted_de") && (await text("#hinweis")).includes("exports_de") && (await text("#hinweis code")) === "module", await text("#hinweis"));
  ok("Eingeklappter Kasten: Überschrift übersetzt", (await text("#alt summary")).includes("mode_de"), await text("#alt"));
  await b.klick("document.querySelector('#alt summary')");
  await b.bis("document.querySelector('#alt p').textContent.includes('_de')");
  ok("Aufgeklappter Kasten wird übersetzt", (await text("#alt p")).includes("differently_de"), await text("#alt p"));
  await b.klick("document.querySelector('#alt summary')");
  await b.klick("document.querySelector('#b')");
  ok("Knopf der Seite arbeitet weiter", (await b.werte("document.querySelector('#b').dataset.n")) === "1");
  ok("Weit unten noch nicht übersetzt", !(await text("#f119")).includes("_de") && erst.remaining > 0, erst);
  await b.werte("scrollTo(0, document.body.scrollHeight), true");
  await b.bis("document.querySelector('#f119').textContent.includes('_de')");
  ok("Blättern übersetzt weiter", (await text("#f119")).includes("_de"), await b.welt("({ y: scrollY, h: innerHeight, r: swtInstance.session._running, s: swtInstance.session.status, k: swtInstance.session._candidates().length, sicht: document.visibilityState })"));
  await b.fertig();

  await b.werte("scrollTo(0, 0), true");
  await b.werte("document.querySelector('#b').removeAttribute('data-n'), true");
  await b.welt("swtInstance.showView('original'), true");
  await warte(300);
  const zurueck = await html();
  ok("Original steht wieder genau da", zurueck === vorher, zurueck === vorher ? "" : abweichung(vorher, zurueck));
  await b.welt("swtInstance.showView('translation'), true");
  await warte(400);
  ok("Zurück zur Übersetzung ohne neue Anfrage an die KI", (await text("#p1")).includes("Read_de"));

  // Original beim Überfahren
  const p = await b.mitte("document.querySelector('#p4')");
  await b.maus("mouseMoved", { x: p.x - 330, y: p.y }); await warte(100);
  await b.maus("mouseMoved", { x: p.x - 325, y: p.y }); await warte(300);
  ok("Original beim Überfahren", (await text(".swt-original-tooltip")) === "Same sentence twice.", await text(".swt-original-tooltip"));
  await b.foto("03-original-beim-ueberfahren");
  await b.maus("mouseMoved", { x: 5, y: 5 }); await warte(200);
  ok("Hinweis verschwindet wieder", (await text(".swt-original-tooltip")) === null);

  // Speicher: neu laden kommt ohne KI aus
  const kiVorher = a.zaehler.ki;
  await b.gehe(`${a.adresse}/artikel.html`);
  await b.bis("document.querySelector('#p1')?.textContent.includes('Read_de')");
  ok("Neu geladen: weiter übersetzt, aus dem Speicher", (await text("#p1")).includes("Read_de") && a.zaehler.ki - kiVorher <= 3, a.zaehler.ki - kiVorher);

  // Weiterklicken mit vollem Seitenwechsel
  await b.klick("document.querySelector('#menu a:nth-child(2)')");
  await b.bis("document.querySelector('#z1')?.textContent.includes('_de')");
  ok("Weiterklicken übersetzt die nächste Seite", (await text("#z1"))?.includes("_de"), await text("#z1"));
  await b.fertig();
  await b.klick("document.querySelector('#zurueck')");
  await b.bis("document.querySelector('#p1')?.textContent.includes('_de')");
  ok("Und wieder zurück", (await text("#p1"))?.includes("_de"));

  // Original gewählt: die nächste Seite bleibt im Original, bietet aber an
  await b.fertig();
  await b.welt("swtInstance.showView('original'), true");
  await b.gehe(`${a.adresse}/zweite.html`);
  await b.bis("Boolean(document.querySelector('.swt-cache-indicator.swt-visible'))");
  ok("Im Original weitergeklickt: Seite bleibt, Angebot erscheint", !(await text("#z1")).includes("_de") && (await text(".swt-cache-indicator")) !== null);
  await b.foto("04-angebot");
  await b.klick("document.querySelector('.swt-cache-indicator')");
  await b.bis("document.querySelector('#z1')?.textContent.includes('_de')");
  ok("Angebot lädt aus dem Speicher", (await text("#z1")).includes("_de"));

  // Wer Zitate im Original will, bekommt sie so; umgeschaltet wird auf der offenen Seite
  await b.gehe(`${a.adresse}/artikel.html`);
  await b.fertig();
  if (!(await b.welt("swtInstance.session?.active === true"))) await uebersetzen();
  await b.bis("document.querySelector('#q').textContent.includes('_de')");
  await b.welt("chrome.storage.sync.set({ keepQuotes: true }), true");
  await b.bis("!document.querySelector('#q').textContent.includes('_de') && document.querySelector('#p1').textContent.includes('_de')");
  ok("Schalter an: Zitate im Original, Rest übersetzt", !(await text("#q")).includes("_de") && !(await text("#hinweis")).includes("_de") && (await text("#p1")).includes("_de"), await text("#q"));
  await b.welt("chrome.storage.sync.set({ keepQuotes: false }), true");
  await b.bis("document.querySelector('#q').textContent.includes('_de')");
  ok("Schalter aus: Zitate wieder übersetzt", (await text("#q")).includes("_de"), await text("#q"));
  await b.fertig();

  // -- Schon deutsch -----------------------------------------------------------------------------------------------------
  await b.gehe(`${a.adresse}/deutsch.html`);
  await b.fertig();
  const anfragen = a.zaehler.anfordern;
  await uebersetzen();
  await warte(600);
  ok("Deutsche Seite: Hinweis statt Übersetzung", !(await text("#d1")).includes("_de") && a.zaehler.anfordern === anfragen && (await text(".swt-notification-container"))?.length > 0, await text(".swt-notification-container"));

};

TEILE.app = async () => {
  // -- Seite ohne Neuladen (Framework) -----------------------------------------------------------------------------------
  await b.gehe(`${a.adresse}/spa.html`);
  await b.fertig();
  await uebersetzen();
  await b.bis("document.querySelector('#app p')?.textContent.includes('_de')");
  ok("App-Seite übersetzt", (await text("#app p"))?.includes("all_de open_de tasks_de"), await text("#app p"));
  await b.klick("document.querySelector('#nav-b')");
  await b.bis("document.querySelector('#app p')?.textContent.includes('details_de')");
  ok("Wechsel ohne Neuladen übersetzt weiter", (await text("#app p"))?.includes("details_de"), await text("#app p"));
  await b.klick("document.querySelector('#plus')");
  await b.bis("document.querySelector('#zahl').textContent.includes('one_de')");
  ok("Feste Textknoten der App leben weiter", (await text("#zahl")).includes("one_de times_de"), await text("#zahl"));
  await b.klick("document.querySelector('#more')");
  await b.bis("document.querySelector('#liste p')?.textContent.includes('_de')");
  ok("Nachgeladenes wird übersetzt", (await text("#liste p"))?.includes("Freshly_de"));
  await b.werte("history.back(), true");
  await b.bis("document.querySelector('#app p')?.textContent.includes('overview_de')");
  ok("Zurück im Verlauf", (await text("#app p"))?.includes("overview_de"), await text("#app p"));
  await warte(4000);
  const uhrAnfragen = a.zaehler.anfordern;
  await warte(3000);
  ok("Laufende Uhr löst keine Dauer-Anfragen aus", a.zaehler.anfordern - uhrAnfragen <= 2, a.zaehler.anfordern - uhrAnfragen);
  await b.welt("swtInstance.showView('original'), true");
  ok("App-Seite im Original", (await text("#app p")) === "The overview shows all open tasks and their owners.", await text("#app p"));

};

TEILE.weiter = async () => {
  // -- Weiterklicken füllt die Lücken, gleich wie die Übersetzung begann (UEB-3) ----------------------------------------
  const zu = async (knopf, wort) => {
    await b.klick(`document.querySelector('#nav-${knopf}')`);
    await b.bis(`document.querySelector('#app p')?.textContent.includes('${wort}_de')`, 4000);
    return (await text("#app p"))?.includes(`${wort}_de`);
  };
  await b.gehe(`${a.adresse}/spa.html`);
  await b.fertig(); await uebersetzen(); await b.fertig();
  await b.welt("swtInstance.showView('original'), true");
  await b.gehe(`${a.adresse}/spa.html`);
  await b.bis("document.querySelector('.swt-cache-indicator.swt-visible')");
  await b.klick("document.querySelector('.swt-cache-indicator')");
  await b.fertig();
  ok("Nach dem Hinweis 'Übersetzung verfügbar' übersetzt die nächste Seite weiter", await zu("b", "details"), await text("#app p"));

  a.texte.clear();
  a.steuern.aus = true;
  await zu("a", "overview");
  ok("Störung beim Weiterklicken: Original bleibt stehen", !(await text("#app p")).includes("_de"), await text("#app p"));
  a.steuern.aus = false;
  ok("Nach einer Störung übersetzt die nächste Seite weiter", await zu("b", "details"), await text("#app p"));

  a.texte.clear();
  a.steuern.laufMs = 2500;
  const abgebrochen = a.zaehler.abgebrochen;
  await b.klick("document.querySelector('#nav-a')");
  await warte(700);
  await b.klick("document.querySelector('#nav-b')");
  await b.bis("document.querySelector('#app p').textContent.includes('details_de')", 9000);
  ok("Schnelles Weiterklicken bestellt die verlassene Seite ab", a.zaehler.abgebrochen > abgebrochen && (await text("#app p")).includes("details_de"), [a.zaehler.abgebrochen - abgebrochen, await text("#app p")]);

  a.steuern.laufMs = 20;
  await b.fertig();
  a.texte.clear();
  await b.welt("swtInstance.stopTranslation(), true");
  ok("Wer anhält, bekommt auch auf der nächsten Seite nichts übersetzt", !(await zu("a", "overview")), await text("#app p"));
};

TEILE.rfc = async () => {
  // -- RFC als reiner Text -----------------------------------------------------------------------------------------------
  await b.gehe(`${a.adresse}/rfc.txt`);
  await b.fertig();
  const rfc = await b.werte("document.querySelector('pre').textContent");
  await uebersetzen();
  await b.fertig();
  const deutsch = await b.werte("document.querySelector('pre').textContent");
  await b.foto("05-rfc", true);
  ok("RFC: Absätze übersetzt", deutsch.includes("Plants_de need_de water_de."));
  ok("RFC: Zeichnung unverändert", ["   |    Version    |     Type      |            Length             |", " 0 1 2 3 4 5 6 7 8 9 0 1"].every((z) => deutsch.includes(z)));
  ok("RFC: Verzeichnis behält Nummern und Punkte, Seitenköpfe unverändert", / 1\. Introduction_de \.{10}/.test(deutsch) && deutsch.includes("[Page 1]"), deutsch.slice(700, 1500));
  ok("RFC: Einrückung bleibt", /\n   o  The_de version_de/.test(deutsch) && /\n      \S/.test(deutsch.slice(deutsch.indexOf("o  The_de version_de"))));
  const zuBreit = deutsch.split("\n").filter((z) => z.length > 80);
  ok("RFC: Zeilen bleiben schmal", !zuBreit.length, zuBreit.slice(0, 3));
  await b.welt("swtInstance.showView('original'), true");
  ok("RFC: Original steht genau da", (await b.werte("document.querySelector('pre').textContent")) === rfc);

};

TEILE.stoerung = async () => {
  // -- Störungen -----------------------------------------------------------------------------------------------------------
  await b.setze({ followMode: "cache" });
  await b.gehe(`${a.adresse}/zweite.html`);
  await b.fertig(); await uebersetzen(); await b.fertig();
  const kiVor = a.zaehler.ki;
  await b.klick("document.querySelector('#zurueck')");
  await warte(2500);
  ok("Weiterklicken 'nur Cache' fragt die KI nicht", a.zaehler.ki === kiVor && (await text("#p4")).includes("_de") && !(await text("#p1")).includes("_de"), [a.zaehler.ki - kiVor, await text("#p4")]);
  await uebersetzen();
  await b.bis("document.querySelector('#p1').textContent.includes('_de')");
  ok("Und auf Knopfdruck kommt der Rest", (await text("#p1")).includes("_de"));
  await b.setze({ followMode: "off" });
  await b.gehe(`${a.adresse}/zweite.html`);
  await warte(2000);
  ok("Weiterklicken 'aufhören' lässt das Original stehen", !(await text("#z1")).includes("_de"));
  await b.setze({ followMode: "auto" });
  a.texte.clear();
  a.steuern.laufMs = 800;
  await b.gehe(`${a.adresse}/zweite.html`);
  await b.fertig();
  await uebersetzen();
  await warte(500);
  await b.klick("document.querySelector('.swt-progress-stop')");
  await warte(500);
  ok("Stoppen bricht den Auftrag bei der KI ab", a.zaehler.abgebrochen > 0, a.zaehler);
  a.steuern.aus = true;
  await b.gehe(`${a.adresse}/zweite.html`);
  await b.fertig();
  await uebersetzen();
  await warte(1200);
  await b.foto("06-dienst-aus");
  ok("Dienst aus: Meldung, Seite unversehrt", (await text(".swt-notification-container"))?.length > 5 && !(await text("#z1")).includes("_de"), await text(".swt-notification-container"));
  a.steuern.aus = false;
};

TEILE.bedienung = async () => {
  await b.gehe(`${a.adresse}/menue.html`);
  await b.fertig(); await uebersetzen(); await b.fertig();
  ok("Eingeklapptes Menü bleibt offen", (await b.werte("document.querySelector('#u1').textContent")) === "Watering the young plants");
  await b.klick("document.querySelector('#auf')");
  await b.bis("document.querySelector('#u2').textContent.includes('_de')", 4000);
  ok("Aufgeklapptes Menü wird ohne Blättern übersetzt", (await text("#u2")) === "Protecting_de roses_de from_de frost_de", await text("#u2"));

  // Export nimmt, was gerade zu sehen ist
  await b.welt("globalThis.__blobs = []; { const alt = URL.createObjectURL.bind(URL); URL.createObjectURL = (x) => { __blobs.push(x); return alt(x); }; } HTMLAnchorElement.prototype.click = function () { __name = this.download; }; globalThis.__name = ''; true");
  await b.welt("swtInstance.exportAsMarkdown(), true");
  const md = await b.welt("__blobs[0] ? __blobs[0].text() : ''");
  ok("Export als Markdown", md.includes("The_de garden_de handbook_de") && md.includes("- Bring_de") && md.includes("water(plants);"), md.slice(0, 300));
  await b.welt("swtInstance.exportAsText(), true");
  const txt = await b.welt("__blobs[1] ? __blobs[1].text() : ''");
  ok("Export als Text", txt.includes("Every_de morning_de") && !txt.includes("swt-"), txt.slice(0, 300));

  // Auswahl: Symbol, Klick, Karte mit Übersetzung
  await b.welt("swtInstance.showView('original'), true");
  const p = await b.mitte("document.querySelector('#satz')");
  await b.maus("mouseMoved", p);
  await b.werte("(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#satz')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.querySelector('#satz').dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 300, clientY: 300 })); })()");
  await b.bis("Boolean(document.querySelector('.swt-selection-icon.swt-visible'))", 3000);
  await b.klick("document.querySelector('.swt-selection-icon')");
  await b.bis("document.querySelector('.swt-tooltip')?.textContent.includes('_de')", 5000);
  await b.foto("20-auswahl");
  const karte = await b.werte("document.querySelector('.swt-tooltip')?.textContent.replace(/\\s+/g, ' ') ?? ''");
  ok("Auswahl: Symbol und Übersetzung", karte.includes("Every_de morning_de") && karte.includes("wooden_de"), karte.slice(0, 300));
  ok("Auswahl verändert die Seite nicht", (await text("#satz")).startsWith("Every morning the gardener"), await text("#satz"));
};

TEILE.alternativen = async () => {
  const lesen = (ask, w = {}) => b.werte(`chrome.runtime.sendMessage({ action: 'MEMORY', ask: ${JSON.stringify(ask)}, with: ${JSON.stringify(w)} }).then((r) => r.success ? r.result : 'FEHLER ' + r.error)`);
  for (const [weg, einstellung] of [["lmstudio", { lmStudioUrl: a.adresse, lmStudioModel: "probe" }], ["libretranslate", { serviceUrl: a.adresse }]]) {
    await b.setze({ apiType: weg, targetLang: weg === "lmstudio" ? "de" : "fr", ...einstellung });
    await b.gehe(`${a.adresse}/zweite.html`);
    await b.fertig(); await uebersetzen(); await b.fertig();
    ok(`${weg}: Seite übersetzt`, (await text("#z1")).includes("continues_de"), await text("#z1"));
    await b.welt("swtInstance.showView('original'), true");
    await b.gehe(`${a.adresse}/artikel.html`);
    await b.fertig(); await uebersetzen(); await b.fertig();
    ok(`${weg}: Verweise bleiben im Satz`, (await b.werte("document.querySelector('#p1 a').textContent")) === "first_de chapter_de" && (await text("#p1")).includes("soil.check()"), await text("#p1"));
    const fragen = a.zaehler.chat;
    await b.gehe(`${a.adresse}/zweite.html`);
    await b.bis("document.querySelector('#z1').textContent.includes('_de')");
    await b.fertig();
    ok(`${weg}: zweites Mal aus dem Browser`, (await text("#z1")).includes("_de") && a.zaehler.chat === fragen, a.zaehler.chat - fragen);
    await b.welt("swtInstance.showView('original'), true");
  }
  await b.gehe(`${b.EXT}/pages/donate.html`);
  const sites = await lesen("sites");
  ok("Browsercache: Übersicht", sites.length === 1 && sites[0].pages === 2, sites);
  const { entries } = await lesen("sources", { search: "zweite" });
  const vorher = await lesen("stats");
  const folgen = await lesen("preview", { source: entries[0].id });
  ok("Browsercache: Gemeinsames bleibt", entries.length === 1 && folgen.kept >= 1 && folgen.removed > 1, folgen);
  const teil1 = await lesen("texts", { source: `${a.adresse}/artikel.html`, limit: 20 });
  const teil2 = await lesen("texts", { source: `${a.adresse}/artikel.html`, limit: 20, after: teil1.after });
  ok("Browsercache: Texte in Teilen, keine doppelt", teil1.entries.length === 20 && teil2.entries.length === 20 && new Set([...teil1.entries, ...teil2.entries].map((e) => e.id)).size === 40);
  await lesen("remove", folgen.token);
  const danach = await lesen("stats");
  ok("Browsercache: Vorschau und Ergebnis stimmen überein", vorher.texts - danach.texts === folgen.removed && danach.pages === 1, [vorher, folgen, danach]);
  await lesen("remove", { site: "127.0.0.1", art: "seite" });
  ok("Browsercache: Domain gelöscht", (await lesen("stats")).texts === 0);
};

TEILE.oberflaeche = async () => {
  const seite = `${a.adresse}/artikel.html`;
  const inhalt = (js) => `(async () => { const [t] = await chrome.tabs.query({ active: true }); return chrome.tabs.sendMessage(t.id, { action: 'GET_PAGE_INFO' }).then((i) => ${js}); })()`;
  const da = (wahl) => b.werte(`document.querySelector(${JSON.stringify(wahl)})`).then(Boolean);
  await b.gehe(`${a.adresse}/zweite.html`);
  await b.fertig(); await uebersetzen(); await b.fertig();
  // Im Original, sonst übersetzt der neue Tab derselben Website von selbst weiter
  await b.welt("swtInstance.showView('original'), true");
  await b.zweiterTab(seite);
  await warte(1500);

  // -- Seitenleiste: Seite steuern ---------------------------------------------------------------------------------------
  await b.groesse(400, 820);
  await b.fenster("pages/sidepanel.html", seite);
  await b.foto("10-leiste");
  ok("Leiste: Übersetzen frei, Rest gesperrt", !(await da("#translatePage.disabled")) && await da("#continuePage.disabled") && await da("#restorePage.disabled"));
  await b.klick("document.querySelector('#translatePage')");
  await b.bis(inhalt("i.translatedCount > 5 && !i.isTranslating"), 12000);
  await b.bis("!document.querySelector('#restorePage').classList.contains('disabled')", 3000);
  await warte(700);
  await b.foto("11-leiste-uebersetzt");
  ok("Leiste: übersetzt, Rest offen", await da("#translatePage.active") && !(await da("#continuePage.disabled")) && Number(await text("#cacheProgress")) > 0, await text("#cacheProgress"));
  ok("Leiste: Zählung sichtbar", /\d+ neu/.test(await text("#pipelineSteps")), await text("#pipelineSteps"));
  await b.klick("document.querySelector('#restorePage')");
  await b.bis("document.querySelector('#restorePage span:last-child').textContent === chrome.i18n.getMessage('btnShowTranslation')", 3000);
  ok("Leiste: auf Original gewechselt, Karte nennt die Übersetzung", await b.werte(inhalt("i.showsOriginal")), await text("#restorePage"));
  await b.klick("document.querySelector('#restorePage')");
  await b.bis(inhalt("!i.showsOriginal"), 3000);
  ok("Leiste: wieder Übersetzung", await b.werte(inhalt("!i.showsOriginal && i.translatedCount > 5")));
  await b.bis("!document.querySelector('#continuePage').classList.contains('disabled')", 5000);
  await b.klick("document.querySelector('#continuePage')");
  await b.bis(inhalt("i.remaining === 0"), 20000);
  ok("Leiste: Fortsetzen übersetzt den ganzen Rest", await b.werte(inhalt("i.remaining === 0")), await b.werte(inhalt("i")));

  // -- Textfeld ------------------------------------------------------------------------------------------------------------
  const feld = async (t) => {
    await b.werte(`document.querySelector('#sourceText').value = ${JSON.stringify(t)}, document.querySelector('#resultBox').textContent = '', true`);
    await b.klick("document.querySelector('#translateBtn')");
    await b.bis("document.querySelector('#resultBox').textContent.includes('_de') && !document.querySelector('#translateBtn').disabled");
    return text("#resultBox");
  };
  ok("Textfeld: Begriff über die KI mit Alternativen", (await feld("garden gate")).startsWith("Begriff_de") && a.zaehler.chat === 1);
  ok("Textfeld: Absätze über den Übersetzer", (await feld("The first paragraph is about water.\n\nThe second paragraph is about light.")) === "The_de first_de paragraph_de is_de about_de water_de.\n\nThe_de second_de paragraph_de is_de about_de light_de.", await text("#resultBox"));

  // -- Reiter Cache --------------------------------------------------------------------------------------------------------
  for (let i = 0; i < 130; i++) a.quellen.set(`m${i}`, { kennung: `m${i}`, app: "Probe", art: "seite", adresse: `https://viele.test/seite/${i}`, titel: `Viele Seiten ${i}`, bereich: "viele.test", benutzt: -i });
  const zeilen = () => b.werte("document.querySelectorAll('.memory-row').length");
  const namen = () => b.werte("[...document.querySelectorAll('.memory-row .memory-name')].map((e) => e.textContent)");
  const auf = async (name) => { await b.klick(`[...document.querySelectorAll('.memory-row')].find((r) => r.querySelector('.memory-name').textContent.startsWith(${JSON.stringify(name)}))`); await warte(400); };
  const halten = async (ausdruck, ms) => { await b.klick(ausdruck, { halten: ms }); await warte(700); };
  await b.klick("document.querySelector('.tab[data-tab=cache]')");
  await warte(900);
  await b.foto("12-cache-domains");
  ok("Cache: Domains, große zuerst, Textfeld dabei", (await namen())[0] === "viele.test" && (await namen()).includes("127.0.0.1") && (await namen()).includes("Textfeld"), await namen());
  ok("Cache: Diese Seite erkannt", (await text("[data-memory=pageName]")) === "Garden notes", await text("[data-memory=pageName]"));
  await auf("viele.test");
  const zuerst = await zeilen();
  for (let i = 0; i < 6; i++) { await b.werte("(() => { const l = document.querySelector('.memory-list'); l.scrollTop = l.scrollHeight; return true; })()"); await warte(250); }
  ok("Cache: Seiten laden beim Rollen nach", zuerst < 130 && (await zeilen()) === 130, [zuerst, await zeilen()]);
  await b.werte("(() => { const s = document.querySelector('.memory-search'); s.value = 'Seiten 77'; s.dispatchEvent(new Event('input')); return true; })()");
  await warte(700);
  ok("Cache: Suche in der Domain", (await namen()).join() === "Viele Seiten 77", await namen());
  await b.foto("13-cache-suche");
  await b.werte("(() => { const s = document.querySelector('.memory-search'); s.value = ''; return true; })()");
  await b.klick("document.querySelector('[data-memory=back]')");
  await warte(400);
  await auf("127.0.0.1");
  await auf("Second page");
  await b.foto("14-cache-texte");
  const vorAnzahl = a.texte.size;
  ok("Cache: Texte nach Abschnitt", (await b.werte("document.querySelectorAll('.memory-section').length")) >= 1 && (await namen()).some((n) => n.includes("continues_de")), await namen());
  const letzte = "document.querySelector('.memory-row').querySelector('[data-hold]')";
  await halten(letzte, 300);
  ok("Cache: Kurzer Klick löscht nichts", a.texte.size === vorAnzahl);
  const p = await b.mitte(letzte);
  await b.maus("mouseMoved", p); await b.maus("mousePressed", p); await warte(550);
  await b.foto("15-cache-halten");
  ok("Cache: Beim Halten steht da, was verschwindet", /(Löscht|Deletes) 1 /.test(await text("[data-memory=hint]")), await text("[data-memory=hint]"));
  await warte(900); await b.maus("mouseReleased", p); await warte(500);
  ok("Cache: Eine Sekunde halten löscht genau einen Text", a.texte.size === vorAnzahl - 1, [vorAnzahl, a.texte.size]);
  const gemeinsam = [...a.texte.values()].filter((e) => e.quellen.size > 1).length;
  const zweite = [...a.quellen.values()].find((q) => q.adresse.endsWith("zweite.html")).kennung;
  await halten("document.querySelector('[data-memory=levelDelete]')", 1200);
  ok("Cache: Ganze Seite gelöscht, Gemeinsames bleibt", !a.quellen.has(zweite) && [...a.texte.values()].filter((e) => e.original === "Same sentence twice.").length === 1, { gemeinsam });
  ok("Cache: Danach eine Ebene höher", (await text("[data-memory=title]")) === "127.0.0.1", await text("[data-memory=title]"));
  await halten("document.querySelector('[data-memory=pageDelete]')", 1200);
  ok("Cache: Diese Seite gelöscht", ![...a.quellen.values()].some((q) => q.adresse === seite) && await da("[data-memory=pageDelete]:disabled"));
  await b.klick("document.querySelector('[data-memory=back]')");
  await warte(400);
  await halten("[...document.querySelectorAll('.memory-row')].find((r) => r.textContent.includes('viele.test')).querySelector('[data-hold]')", 1200);
  ok("Cache: Domain gelöscht", ![...a.quellen.values()].some((q) => q.bereich === "viele.test") && !(await namen()).includes("viele.test"), await namen());
  await b.foto("16-cache-danach");
  await b.klick("document.querySelector('.tab[data-tab=stats]')");
  await warte(500);
  await b.foto("17-statistik");
  ok("Statistik zählt Neues", Number((await text("#freshTexts")).replace(/\D/g, "")) > 100, await text("#freshTexts"));

  // -- Popup und Einstellungen ---------------------------------------------------------------------------------------------
  await b.groesse(360, 560);
  await b.fenster("popup/popup.html", seite);
  await b.foto("18-popup");
  ok("Popup: nennt den Cache, Wechsel frei", (await text("#cacheBadgeText")).length > 3 && !(await da("#restorePage.disabled")), await text("#cacheBadgeText"));
  await b.groesse(1100, 900);
  await b.gehe(`${b.EXT}/pages/options.html`, 700);
  await b.klick("document.querySelector('#testMemory')");
  await b.bis("document.querySelector('#memoryTestResult.success')?.textContent || null", 4000);
  ok("Einstellungen: Verbindung zum Cache", await da("#memoryTestResult.success"), await text("#memoryTestResult"));
  a.steuern.verbot = true;
  await b.klick("document.querySelector('#testMemory')");
  await b.bis("Boolean(document.querySelector('#memoryTestResult.error'))", 4000);
  ok("Einstellungen: fehlendes Recht wird genannt", (await text("#memoryTestResult")).includes("Recht"), await text("#memoryTestResult"));
  a.steuern.verbot = false;
  await b.foto("19-einstellungen", true);
  await b.werte("(() => { const f = document.querySelector('#followMode'); f.value = 'off'; f.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await warte(500);
  ok("Einstellungen: Wahl gespeichert", (await b.werte("chrome.storage.sync.get('followMode').then((s) => s.followMode)")) === "off");
};

try {
  await TEILE[teil]();
} catch (e) {
  ok("Prüfstand läuft durch", false, e.stack);
}
await b.ende();
await a.schliesse();

function abweichung(x, y) {
  let i = 0;
  while (x[i] === y[i] && i < x.length) i++;
  return `ab ${i}: ${JSON.stringify(x.slice(i - 40, i + 60))} statt ${JSON.stringify(y.slice(i - 40, i + 60))}`;
}
