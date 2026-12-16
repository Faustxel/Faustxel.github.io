/**
 * The lore archive: every recorded place in one bound book.
 *
 * Opened from the button at the top right. On the left is an index of all
 * places, nested as they are on the map (kingdom → region → city → building),
 * with a filter. On the right is the full entry for the chosen place, written
 * by the same renderer as the folio, so the two never disagree.
 *
 * Every place that stands on a map has a "Go there" button. It closes the
 * archive, selects the place and flies the camera to it, in whichever view
 * (2D or 3D) is showing. Nothing here is stored twice: the archive reads the
 * same store as the map.
 */

import { typeOf, glyphSVG } from './types.js';
import { escapeHTML } from './markers.js';

const GO_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.2"/><circle cx="10" cy="10" r="1.6"/><path d="M10 1.5v3.2M10 15.3v3.2M1.5 10h3.2M15.3 10h3.2"/></svg>';

export class Archive {
  constructor({ root, button, store, folio, onGo, onOpen, onClose, getSelected }) {
    this.root = root;
    this.button = button;
    this.store = store;
    this.folio = folio;
    this.onGo = onGo;
    this.onOpen = onOpen || (() => {});
    this.onClose = onClose || (() => {});
    this.getSelected = getSelected || (() => null);
    this.currentId = null;
    this.query = '';

    root.dataset.noPan = '';
    root.innerHTML = `
      <div class="archive__book" role="dialog" aria-modal="true" aria-labelledby="archive-title">
        <header class="archive__head">
          <h1 class="archive__title" id="archive-title">The Lore Archive</h1>
          <p class="archive__count"></p>
          <label class="archive__filter">
            <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="M12.6 12.6 17 17"/></svg>
            <input type="search" placeholder="Filter the archive…" autocomplete="off" spellcheck="false" aria-label="Filter the archive">
          </label>
          <button type="button" class="archive__close" aria-label="Close the archive" title="Close (Esc)">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15"/></svg>
          </button>
        </header>
        <div class="archive__body">
          <nav class="archive__index" aria-label="Places in the archive" data-scroll></nav>
          <article class="archive__leaf" data-scroll></article>
        </div>
      </div>`;
    this.index = root.querySelector('.archive__index');
    this.leaf = root.querySelector('.archive__leaf');
    this.count = root.querySelector('.archive__count');
    this.input = root.querySelector('.archive__filter input');

    button.addEventListener('click', () => (this.isOpen ? this.close() : this.open(this.getSelected())));
    root.querySelector('.archive__close').addEventListener('click', () => this.close());
    root.addEventListener('click', (e) => {
      if (e.target === root) { this.close(); return; }
      const go = e.target.closest('[data-go]');
      if (go) { e.preventDefault(); this.go(go.dataset.go); return; }
      const back = e.target.closest('[data-back]');
      if (back) { this.root.classList.remove('is-reading'); return; }
      const link = e.target.closest('[data-goto], [data-entry]');
      if (link) { e.preventDefault(); this.show(link.dataset.entry || link.dataset.goto); }
    });
    this.input.addEventListener('input', () => { this.query = this.input.value; this.renderIndex(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const first = this.index.querySelector('.archive__entry.is-match [data-entry]');
      if (first) this.show(first.dataset.entry);
    });
    // Esc closes the archive before anything else hears it.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) { e.stopImmediatePropagation(); e.preventDefault(); this.close(); }
    }, true);
    store.on(() => { if (this.isOpen) { this.renderIndex(); if (this.currentId) this.show(this.currentId, { keepScroll: true }); } });
  }

  get isOpen() { return this.root.classList.contains('is-open'); }

  /** Open the archive, at the given place's entry (or the last one read). */
  open(id) {
    this.renderIndex();
    const start = (id && this.store.get(id)) ? id : (this.currentId && this.store.get(this.currentId) ? this.currentId : this.firstId());
    if (start) this.show(start);
    this.root.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => this.root.classList.add('is-open'));
    this.onOpen();
    // On a phone the list comes first; on a desktop the cursor goes to the filter.
    if (window.innerWidth > 720) setTimeout(() => this.input.focus({ preventScroll: true }), 60);
    else this.root.classList.remove('is-reading');
  }

  close() {
    if (!this.isOpen) return;
    this.root.classList.remove('is-open');
    this.button.setAttribute('aria-expanded', 'false');
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { if (!this.isOpen) this.root.hidden = true; }, 350);
    this.onClose();
  }

  /** Close the book and send the camera to the place. */
  go(id) {
    this.close();
    this.onGo(id);
  }

  /* ---------- the index ---------- */

  /** Places at the top of the tree, realms first, then by importance. */
  roots() {
    return this.store.all()
      .filter((l) => !this.store.parentOf(l))
      .sort(byWeight);
  }

  firstId() { return this.roots()[0]?.id || null; }

  renderIndex() {
    const all = this.store.all();
    const placed = all.filter((l) => Array.isArray(l.at)).length;
    this.count.textContent = `${all.length} ${all.length === 1 ? 'place' : 'places'} recorded` +
      (placed < all.length ? ` · ${all.length - placed} not yet on the map` : '');

    const q = this.query.trim().toLowerCase();
    const matches = q ? new Set(all.filter((l) => haystack(l).includes(q)).map((l) => l.id)) : null;
    // Keep the ancestors of a match, so a match is always seen in its place.
    const keep = matches ? new Set() : null;
    if (matches) for (const id of matches) for (const a of this.store.ancestry(this.store.get(id))) keep.add(a.id);

    const branch = (loc, depth) => {
      if (keep && !keep.has(loc.id)) return '';
      const kids = this.store.childrenOf(loc).sort(byWeight);
      const t = typeOf(loc);
      const seal = t.marker === 'label' ? '<span class="archive__dot"></span>' : glyphSVG(loc.glyph || t.glyph);
      const go = Array.isArray(loc.at)
        ? `<button type="button" class="archive__go" data-go="${escapeHTML(loc.id)}" title="Go to ${escapeHTML(loc.name || loc.id)} on the map" aria-label="Go to ${escapeHTML(loc.name || loc.id)} on the map">${GO_ICON}</button>`
        : '<span class="archive__unplaced" title="Not yet on the map">unmapped</span>';
      const cls = ['archive__entry', `archive__entry--${t.category}`];
      if (matches) cls.push(matches.has(loc.id) ? 'is-match' : 'is-context');
      if (loc.id === this.currentId) cls.push('is-current');
      return `<li class="${cls.join(' ')}" style="--depth:${depth}">
          <div class="archive__row">
            <a href="#${encodeURIComponent(loc.id)}" data-entry="${escapeHTML(loc.id)}">
              <span class="archive__seal">${seal}</span>
              <span class="archive__name">${escapeHTML(loc.name || loc.id)}</span>
              <span class="archive__type">${escapeHTML(loc.typeLabel || t.label)}</span>
            </a>
            ${go}
          </div>
          ${kids.length ? `<ul>${kids.map((k) => branch(k, depth + 1)).join('')}</ul>` : ''}
        </li>`;
    };
    const html = this.roots().map((r) => branch(r, 0)).join('');
    this.index.innerHTML = html
      ? `<ul class="archive__tree">${html}</ul>`
      : '<p class="archive__none">Nothing in the archive answers to that.</p>';
  }

  /* ---------- the entry ---------- */

  show(id, { keepScroll = false } = {}) {
    const loc = this.store.get(id);
    if (!loc) return;
    this.currentId = loc.id;
    const cat = typeOf(loc).category;
    this.leaf.className = `archive__leaf folio--${cat} folio--t-${loc.type || 'poi'}`;
    if (loc.color) this.leaf.style.setProperty('--accent', loc.color);
    else this.leaf.style.removeProperty('--accent');

    const where = this.store.ancestry(loc).slice(0, -1)
      .map((a) => `<a href="#${encodeURIComponent(a.id)}" data-entry="${escapeHTML(a.id)}">${escapeHTML(a.name || a.id)}</a>`)
      .join('<span aria-hidden="true"> › </span>');
    const go = Array.isArray(loc.at)
      ? `<button type="button" class="archive__travel" data-go="${escapeHTML(loc.id)}">${GO_ICON}<span>Go there</span></button>`
      : '<p class="archive__travel archive__travel--none">Not yet placed on the map</p>';
    this.leaf.innerHTML = `
      <div class="archive__bar">
        <button type="button" class="archive__back" data-back aria-label="Back to the index">‹ Index</button>
        <nav class="archive__where" aria-label="Where this is">${where}</nav>
        ${go}
      </div>
      <div class="archive__text">${this.folio.render(loc, { archive: true })}</div>`;
    if (!keepScroll) this.leaf.scrollTop = 0;
    this.root.classList.add('is-reading');

    for (const el of this.index.querySelectorAll('.archive__entry.is-current')) el.classList.remove('is-current');
    const row = this.index.querySelector(`[data-entry="${CSS.escape(loc.id)}"]`);
    if (row) {
      row.closest('.archive__entry').classList.add('is-current');
      row.scrollIntoView({ block: 'nearest' });
    }
  }
}

function byWeight(a, b) {
  const ta = typeOf(a), tb = typeOf(b);
  const realm = (t) => (t.category === 'realm' ? 1 : 0);
  return realm(tb) - realm(ta)
    || (tb.rank || 0) - (ta.rank || 0)
    || (b.labelPriority || 0) - (a.labelPriority || 0)
    || String(a.name || a.id).localeCompare(String(b.name || b.id));
}

function haystack(loc) {
  const t = typeOf(loc);
  return [loc.name, loc.id, ...(loc.aliases || []), loc.typeLabel, t.label, loc.summary, loc.faction, ...(loc.tags || [])]
    .filter(Boolean).join(' ').toLowerCase();
}
