// Attrappe für den Prüfstand: beantwortet die Wege der Leitstelle (Übersetzer, Modelle, Chat) im Speicher und liefert die
// Prüfseiten aus. Übersetzt wird durch ein angehängtes "_de" je Wort, damit sich Original und Übersetzung sicher unterscheiden
// lassen. Texte mit "SWAP" kommen mit vertauschten Marken zurück, mit "BROKEN" als Fehler, mit "SLOW" verspätet.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const SEITEN = path.join(path.dirname(fileURLToPath(import.meta.url)), "pruefseiten");
const ARTEN = { ".html": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8" };
export const SCHLUESSEL = "probe-schluessel";

export function uebersetze(text) {
  let fertig = text.replace(/<\/?x\d+>|⟦\d+⟧|\p{L}[\p{L}\d'-]*/gu, (w) => (/^[<⟦]/.test(w) ? w : `${w}_de`));
  if (text.includes("SWAP")) {
    const teile = [...fertig.matchAll(/<x(\d+)>.*?<\/x\1>/g)].map((m) => m[0]);
    if (teile.length === 2) fertig = fertig.replace(teile[0], "\u0001").replace(teile[1], teile[0]).replace("\u0001", teile[1]);
  }
  return fertig;
}

export async function starteAttrappe({ port = 0, laufMs = 60 } = {}) {
  const texte = new Map();          // Kennung -> { original, uebersetzung, quellen: Map(kennung -> abschnitt), richtung }
  const quellen = new Map();        // Kennung -> { adresse, titel, bereich, art, benutzt }
  const laeufe = new Map();
  const vorschauen = new Map();
  const zaehler = { abrufen: 0, anfordern: 0, ki: 0, chat: 0, abgebrochen: 0 };
  const steuern = { laufMs, aus: false, verbot: false };
  let n = 0;
  const kennung = (...teile) => crypto.createHash("sha256").update(teile.join("\u0000")).digest("hex").slice(0, 32);

  function merken(quelle) {
    if (!quelle?.adresse) return null;
    const k = kennung(quelle.art, quelle.adresse);
    const bereich = quelle.art === "seite" ? new URL(quelle.adresse).hostname : quelle.bereich || "";
    quellen.set(k, { kennung: k, app: "Probe", art: quelle.art, adresse: quelle.adresse, titel: quelle.titel || "", bereich, benutzt: ++n });
    return k;
  }

  function abrufen({ richtung, texte: stapel, quelle }) {
    const q = merken(quelle);
    const treffer = [], fehlt = [];
    for (const t of stapel) {
      const k = kennung(richtung.von, richtung.nach, richtung.fachgebiet, t.format, t.text);
      const e = texte.get(k);
      if (!e) { fehlt.push(t.nr); continue; }
      if (q) e.quellen.set(q, t.abschnitt || "");
      treffer.push({ nr: t.nr, uebersetzung: e.uebersetzung, modell: "probe", herkunft: "ki", kennung: k });
    }
    return { treffer, fehlt, dauer_ms: 1, q };
  }

  function anfordern(anfrage) {
    const { q, ...antwort } = abrufen(anfrage);
    if (!antwort.fehlt.length) return { ...antwort, lauf: null, meldung: "" };
    const lauf = { id: kennung("lauf", ++n), treffer: [], fehler: [], zustand: "laeuft", gesamt: antwort.fehlt.length };
    laeufe.set(lauf.id, lauf);
    const offen = anfrage.texte.filter((t) => antwort.fehlt.includes(t.nr));
    (async () => {
      for (const t of offen) {
        await new Promise((r) => setTimeout(r, t.text.includes("SLOW") ? 1500 : steuern.laufMs));
        if (lauf.zustand !== "laeuft") return;
        zaehler.ki++;
        if (t.text.includes("BROKEN")) { lauf.fehler.push({ nr: t.nr, grund: "Marken fehlen" }); continue; }
        const r = anfrage.richtung;
        const k = kennung(r.von, r.nach, r.fachgebiet, t.format, t.text);
        const uebersetzung = uebersetze(t.text);
        texte.set(k, { kennung: k, original: t.text, uebersetzung, richtung: r, quellen: new Map(q ? [[q, t.abschnitt || ""]] : []) });
        lauf.treffer.push({ nr: t.nr, uebersetzung, modell: "probe", herkunft: "ki", kennung: k });
      }
      lauf.zustand = "fertig";
    })();
    return { ...antwort, lauf: lauf.id, meldung: "" };
  }

  async function laufstand(id, ab, warten) {
    const lauf = laeufe.get(id);
    if (!lauf) return null;
    for (let t = 0; t < warten * 1000 && lauf.zustand === "laeuft" && lauf.treffer.length <= ab; t += 20) await new Promise((r) => setTimeout(r, 20));
    return { kennung: id, zustand: lauf.zustand, meldung: "", gesamt: lauf.gesamt, treffer: lauf.treffer.slice(ab), weiter: lauf.treffer.length, fehler: lauf.fehler };
  }

  const blaettern = (liste, weiter, grenze) => {
    const ab = Number(weiter) || 0;
    return { eintraege: liste.slice(ab, ab + grenze), weiter: ab + grenze < liste.length ? String(ab + grenze) : null };
  };

  function trifft(a) {
    const orte = new Set([...quellen.values()].filter((q) => (!a.quelle || q.kennung === a.quelle) && (!a.bereich || q.bereich === a.bereich) && (!a.art || q.art === a.art)).map((q) => q.kennung));
    const folgen = { texte: 0, texte_weg: 0, fassungen_weg: 0, bleiben_gemeinsam: 0, bleiben_von_hand: 0 };
    const weg = [];
    for (const [k, e] of texte) {
      const hier = [...e.quellen].filter(([q, abschnitt]) => orte.has(q) && (a.abschnitt === undefined || abschnitt === a.abschnitt)).map(([q]) => q);
      if (a.text ? k !== a.text : !hier.length) continue;
      folgen.texte++;
      if (a.text || hier.length === e.quellen.size) { folgen.texte_weg++; folgen.fassungen_weg++; weg.push(k); } else folgen.bleiben_gemeinsam++;
    }
    return { folgen, weg, orte: a.text || a.abschnitt !== undefined ? new Set() : orte };
  }

  async function uebersetzer(weg, methode, suche, body) {
    if (weg === "uebersetzungen/abrufen") { zaehler.abrufen++; const { q, ...a } = abrufen(body); return a; }
    if (weg === "uebersetzungen/anfordern") { zaehler.anfordern++; return anfordern(body); }
    if (weg.startsWith("laeufe/")) {
      const id = weg.slice(7);
      if (methode === "DELETE") { const l = laeufe.get(id); if (l) { l.zustand = "abgebrochen"; zaehler.abgebrochen++; } return ""; }
      return laufstand(id, Number(suche.get("ab")) || 0, Number(suche.get("warten_s")) || 0);
    }
    if (weg === "stand") return { fassung: "probe", bereit: true, bestand: { texte: texte.size, fassungen: texte.size, quellen: quellen.size, platte_mb: 1.5 } };
    if (weg === "bereiche") {
      const zahl = new Map();
      for (const q of quellen.values()) zahl.set(`${q.art} ${q.bereich}`, { app: "Probe", art: q.art, bereich: q.bereich, quellen: (zahl.get(`${q.art} ${q.bereich}`)?.quellen || 0) + 1 });
      return [...zahl.values()];
    }
    if (weg === "quellen") {
      const s = (suche.get("suche") || "").toLowerCase();
      const liste = [...quellen.values()].filter((q) => (!suche.get("bereich") || q.bereich === suche.get("bereich")) && (!suche.get("art") || q.art === suche.get("art"))
        && `${q.adresse} ${q.titel}`.toLowerCase().includes(s)).sort((a, b) => b.benutzt - a.benutzt)
        .map((q) => ({ ...q, texte: [...texte.values()].filter((e) => e.quellen.has(q.kennung)).length, benutzt: new Date().toISOString() }));
      return blaettern(liste, suche.get("weiter"), Number(suche.get("grenze")) || 100);
    }
    const m = weg.match(/^quellen\/(\w+)\/texte$/);
    if (m) {
      const liste = [...texte.values()].filter((e) => e.quellen.has(m[1]))
        .map((e) => ({ kennung: e.kennung, abschnitt: e.quellen.get(m[1]), original: e.original, richtung: e.richtung, fassungen: [{ uebersetzung: e.uebersetzung, modell: "probe", herkunft: "ki" }] }));
      return blaettern(liste, suche.get("weiter"), Number(suche.get("grenze")) || 100);
    }
    if (weg === "loeschen/vorschau") { const id = kennung("v", ++n); vorschauen.set(id, body); return { kennung: id, auswahl: body, folgen: trifft(body).folgen }; }
    if (weg === "loeschen") {
      const { folgen, weg: k, orte } = trifft(vorschauen.get(body.vorschau));
      k.forEach((x) => texte.delete(x));
      for (const e of texte.values()) for (const o of orte) e.quellen.delete(o);
      orte.forEach((o) => quellen.delete(o));
      return { id: "1", zustand: "fertig", ergebnis: { texte: folgen.texte_weg, fassungen: folgen.texte_weg } };
    }
    return null;
  }

  const server = http.createServer(async (anfrage, antwort) => {
    const url = new URL(anfrage.url, "http://x");
    const json = (stand, wert) => { antwort.writeHead(stand, { "Content-Type": "application/json" }); antwort.end(JSON.stringify(wert)); };
    if (url.pathname === "/translate") {
      let text = "";
      for await (const teil of anfrage) text += teil;
      zaehler.chat++;
      return json(200, { translatedText: uebersetze(JSON.parse(text).q) });
    }
    if (!url.pathname.startsWith("/v1/")) {
      const datei = path.join(SEITEN, path.basename(url.pathname));
      if (!fs.existsSync(datei) || !fs.statSync(datei).isFile()) { antwort.writeHead(404); return antwort.end(); }
      antwort.writeHead(200, { "Content-Type": ARTEN[path.extname(datei)] || "application/octet-stream" });
      return antwort.end(fs.readFileSync(datei));
    }
    let roh = "";
    for await (const teil of anfrage) roh += teil;
    const stapel = roh && url.pathname === "/v1/chat/completions" && JSON.parse(roh).messages.at(-1).content;
    if (stapel && stapel.startsWith("[")) {
      zaehler.chat++;
      const items = JSON.parse(stapel).map(({ nr, text }) => ({ nr, translation: uebersetze(text) }));
      return json(200, { choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } });
    }
    if (steuern.aus) return json(503, { error: { code: "dienst_nicht_erreichbar", message: "Der Übersetzer antwortet nicht" } });
    if (anfrage.headers.authorization !== `Bearer ${SCHLUESSEL}`) return json(401, { error: { code: "kein_zugang", message: "Schlüssel fehlt" } });
    if (url.pathname === "/v1/models") return json(200, { data: [{ id: "probe-modell" }] });
    if (url.pathname === "/v1/chat/completions") {
      zaehler.chat++;
      return json(200, { choices: [{ message: { content: JSON.stringify({ translation: "Begriff_de", alternatives: ["Wort_de", "Ausdruck_de"], context_notes: "" }) } }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } });
    }
    if (steuern.verbot) return json(403, { error: { code: "faehigkeit_nicht_erlaubt", message: "Recht uebersetzen fehlt" } });
    const wert = await uebersetzer(url.pathname.slice("/v1/uebersetzer/".length), anfrage.method, url.searchParams, roh ? JSON.parse(roh) : null);
    if (wert === "") { antwort.writeHead(204); return antwort.end(); }
    return wert === null ? json(404, { detail: "nicht da" }) : json(200, wert);
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { adresse: `http://127.0.0.1:${server.address().port}`, zaehler, steuern, texte, quellen, laeufe, schliesse: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
