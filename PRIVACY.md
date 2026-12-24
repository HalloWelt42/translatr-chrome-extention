# Datenschutz

Version 1.1 - Stand Dezember 2026

## 1. Grundsatz

Smart Translator spricht nur mit Diensten, die der Nutzer selbst einträgt. Texte zum Übersetzen gehen an den gewählten Dienst, sonst verlässt nichts den Browser.

## 2. Gespeicherte Daten

**Browser-Speicher (chrome.storage)**
- Einstellungen (Backend-Typ, Server-URLs, Sprache)
- Übersetzungsverlauf (letzte Übersetzungen im Popup)
- Token-Statistiken (Anzahl verbrauchter LLM-Tokens)

**Cache in diesem Browser (IndexedDB)**, mit LM Studio direkt oder LibreTranslate
- Original, Übersetzung, Adresse und Titel der Seite

**Cache beim gemeinsamen Übersetzer**, mit der eigenen Leitstelle
- Dieselben Angaben, gespeichert auf dem eigenen Server des Nutzers und für alle seine Geräte sichtbar

## 3. Externe Verbindungen

Die Software verbindet sich nur mit Diensten, die der Nutzer selbst konfiguriert:

| Dienst | Zweck | Gesendete Daten |
|--------|-------|-----------------|
| LibreTranslate | Übersetzung | Zu übersetzender Text, Sprachpaar |
| LM Studio | LLM-Übersetzung | Zu übersetzender Text, System-Prompt, Sprachpaar |
| Eigene Leitstelle | Übersetzung und gemeinsamer Cache | Zu übersetzender Text, Sprachpaar, Adresse und Titel der Seite |

Alle diese Dienste werden vom Nutzer selbst betrieben. Es gibt keine Verbindung zu öffentlichen Cloud-Diensten oder Tracking-Netzwerken.

## 4. Tracking und Analyse

Smart Translator verwendet:

- Keine Cookies
- Kein Tracking
- Keine Telemetrie
- Keine Werbung
- Keine Analytics

## 5. Berechtigungen

Die Extension benötigt folgende Chrome-Berechtigungen:

| Berechtigung | Zweck |
|--------------|-------|
| storage | Speichern von Einstellungen und Verlauf |
| contextMenus | Rechtsklick-Menü |
| sidePanel | Seitenleiste |
| Zugriff auf Webseiten | Texte der Seite lesen und die Übersetzung einsetzen |

## 6. Datenlöschung

Alle lokal gespeicherten Daten können jederzeit gelöscht werden:

- Cache: In der Seitenleiste unter "Cache", je Text, Abschnitt, Seite oder Domain
- Alle Daten: Durch Deinstallation der Extension

---

(c) 2025-2026 HalloWelt42
