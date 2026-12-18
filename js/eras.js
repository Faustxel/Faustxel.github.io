/**
 * Eras: step through the ages of the world and see the map as it stood.
 *
 * The control sits under the search in the top left: ‹ and › step to an
 * earlier or later era, and the era's name opens a card with every era on a
 * line and the chosen one's story. Keys [ and ] step too.
 *
 * The eras themselves are data (data/eras.json). Each lists the places that
 * stand in it, or "all", with optional notes and conditions per place. Only
 * what the lore places in an era is shown in it; nothing is invented to fill
 * the older maps. The store applies the filter, so the 2D markers, the
 * borders, the 3D models and the 3D borders all follow it from one source.
 */

import { escapeHTML } from './markers.js';

const CLOCK = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 2.5h9M5.5 17.5h9"/><path d="M6.5 2.5c0 4 7 4.5 7 7.5s-7 3.5-7 7.5M13.5 2.5c0 4-7 4.5-7 7.5s7 3.5 7 7.5"/></svg>';

export class Eras {
  constructor({ root, list, onChange }) {
    this.root = root;
    this.list = list;
    this.onChange = onChange;
    this.index = list.length - 1;  // the present

    root.dataset.noPan = '';
    root.innerHTML = `
      <div class="era__bar">
        <button type="button" class="era__step" data-step="-1" aria-label="Earlier era" title="Earlier era ([)">‹</button>
        <button type="button" class="era__name" aria-expanded="false" aria-controls="era-card" title="The ages of the world">
          ${CLOCK}<span class="era__label"></span>
        </button>
        <button type="button" class="era__step" data-step="1" aria-label="Later era" title="Later era (])">›</button>
      </div>
      <section class="era__card" id="era-card" hidden>
        <ol class="era__line">${list.map((e, i) => `
          <li><button type="button" data-era="${i}">
            <span class="era__dot" aria-hidden="true"></span>
            <span class="era__item-name">${escapeHTML(e.name)}</span>
            <span class="era__item-when">${escapeHTML(e.when || '')}</span>
          </button></li>`).join('')}
        </ol>
        <div class="era__story"></div>
      </section>`;
    this.label = root.querySelector('.era__label');
    this.nameBtn = root.querySelector('.era__name');
    this.card = root.querySelector('.era__card');
    this.story = root.querySelector('.era__story');

    root.addEventListener('click', (e) => {
      const step = e.target.closest('[data-step]');
      if (step) { this.step(Number(step.dataset.step)); this.open(); return; }
      const pick = e.target.closest('[data-era]');
      if (pick) { this.go(Number(pick.dataset.era)); return; }
      if (e.target.closest('.era__name')) this.isOpen ? this.close() : this.open();
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.isOpen && !root.contains(e.target)) this.close();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) { e.stopImmediatePropagation(); this.close(); }
    }, true);
    this.paint();
  }

  get era() { return this.list[this.index]; }
  get isPresent() { return this.index === this.list.length - 1; }
  get isOpen() { return !this.card.hidden; }

  step(d) { this.go(this.index + d); }

  go(i) {
    const next = Math.max(0, Math.min(this.list.length - 1, i));
    if (next === this.index) return;
    this.index = next;
    this.paint();
    this.onChange(this.era);
  }

  /** Jump to an era by its id (e.g. "present"). */
  goTo(id) {
    const i = this.list.findIndex((e) => e.id === id);
    if (i >= 0) this.go(i);
  }

  open() {
    this.card.hidden = false;
    this.nameBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => this.card.classList.add('is-open'));
  }

  close() {
    this.card.classList.remove('is-open');
    this.card.hidden = true;
    this.nameBtn.setAttribute('aria-expanded', 'false');
  }

  paint() {
    const era = this.era;
    this.label.textContent = era.name;
    this.root.dataset.tone = era.tone || 'present';
    this.root.querySelector('[data-step="-1"]').disabled = this.index === 0;
    this.root.querySelector('[data-step="1"]').disabled = this.isPresent;
    this.root.querySelectorAll('[data-era]').forEach((b, i) => {
      b.classList.toggle('is-current', i === this.index);
      b.classList.toggle('is-past', i < this.index);
      if (i === this.index) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    });
    const count = era.places === 'all' ? '' : `<p class="era__count">${era.places.length ? `${era.places.length} ${era.places.length === 1 ? 'place' : 'places'} known in this age` : 'Nothing on the map is known in this age'}</p>`;
    this.story.innerHTML = `
      <p class="era__when">${escapeHTML(era.when || '')}</p>
      <h2 class="era__title">${escapeHTML(era.name)}</h2>
      <p class="era__summary">${escapeHTML(era.summary || '')}</p>
      ${count}
      ${this.isPresent ? '' : '<button type="button" class="era__home" data-era="' + (this.list.length - 1) + '">Return to the present</button>'}`;
  }
}
