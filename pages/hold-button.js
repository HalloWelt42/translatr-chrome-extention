/**
 * Smart Translator - Löschen durch Halten
 *
 * Eine Sekunde halten löst aus, die Fläche der Zeile füllt sich dabei. Schon beim Überfahren zeigt onPreview, was
 * verschwände. Losgelassen wird abgebrochen.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};
  const HOLD_MS = 1000;
  const HOVER_MS = 200;

  /**
   * Bedient alle Knöpfe [data-hold] unter `area`, auch später nachgeladene
   * @param {{ onPreview: (btn) => void, onLeave: () => void, onHeld: (btn) => Promise<void> }} actions
   */
  SWT.holdButtons = function (area, { onPreview, onLeave, onHeld }) {
    let held = null;
    let hover = null;

    const buttonOf = (e) => {
      const btn = e.target.closest?.('[data-hold]');
      return btn && !btn.disabled ? btn : null;
    };
    const surface = (btn) => btn.closest('[data-hold-surface]') || btn;

    const release = () => {
      if (!held) return;
      clearTimeout(held.timer);
      surface(held.btn).classList.remove('holding');
      held = null;
    };
    const press = (btn) => {
      if (held) return;
      onPreview(btn);
      surface(btn).style.setProperty('--hold', `${HOLD_MS}ms`);
      surface(btn).classList.add('holding');
      held = { btn, timer: setTimeout(async () => { release(); await onHeld(btn); }, HOLD_MS) };
    };

    area.addEventListener('pointerdown', (e) => {
      const btn = buttonOf(e);
      if (btn && e.button === 0) { e.preventDefault(); btn.focus(); press(btn); }
    });
    for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, release);
    area.addEventListener('click', (e) => { if (buttonOf(e)) e.stopPropagation(); }, true);
    area.addEventListener('keydown', (e) => {
      const btn = buttonOf(e);
      if (!btn || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      if (!e.repeat) press(btn);
    });
    area.addEventListener('keyup', release);
    area.addEventListener('pointerover', (e) => {
      const btn = buttonOf(e);
      if (btn === hover?.btn) return;
      clearTimeout(hover?.timer);
      if (held && held.btn !== btn) release();
      if (hover && !btn) onLeave();
      hover = btn && { btn, timer: setTimeout(() => onPreview(btn), HOVER_MS) };
    });
    area.addEventListener('pointerleave', () => { clearTimeout(hover?.timer); hover = null; release(); onLeave(); });
  };
})(globalThis);
