/**
 * Smart Translator - Zustand der Seite für Popup und Seitenleiste
 *
 * Reine Logik ohne DOM: leitet aus der Auskunft der Seite (GET_PAGE_INFO) ab, welche Knöpfe etwas bewirken.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};

  SWT.PageState = {
    derive(info) {
      if (!info) return 'unavailable';
      if (info.isTranslating) return 'translating';
      if (info.isTranslated) return 'translated';
      if (info.translatedCount > 0 || info.remaining > 0) return 'partial';
      return 'idle';
    },

    deriveActions(info) {
      const state = this.derive(info);
      const begun = state === 'translated' || state === 'partial' || state === 'translating';
      return {
        translate: { enabled: state === 'idle' || !!info?.showsOriginal, active: begun && !info.showsOriginal },
        continue: {
          enabled: state === 'partial' && !info.showsOriginal,
          badge: state === 'partial' ? String(info.remaining) : ''
        },
        view: { enabled: begun, shows: info?.showsOriginal ? 'original' : 'translation' },
        loadCache: { enabled: state === 'idle' && !!info.cacheAvailable }
      };
    }
  };
})(globalThis);
