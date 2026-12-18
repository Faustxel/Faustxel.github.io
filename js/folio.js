/**
 * The folio: the parchment leaf that unfolds when a place is chosen.
 *
 * Everything shown is read from the location object; the layout and the
 * order of sections come from the location's category in types.js, so a
 * kingdom, a dungeon and a tavern each read differently without any
 * per-place code.
 */

import { typeOf, categoryOf, glyphSVG, HOOK_KINDS } from './types.js';
import { escapeHTML } from './markers.js';

export class Folio {
  constructor({ root, body, closeBtn, store, onNavigate, onClose, onOpenMap, onCloseMap, getMapId, extras, note }) {
    this.root = root;
    this.body = body;
    this.store = store;
    this.onNavigate = onNavigate;
    this.onClose = onClose;
    this.onOpenMap = onOpenMap;
    this.onCloseMap = onCloseMap;
    this.getMapId = getMapId || (() => null);
    this.extras = extras || (() => '');
    this.note = note || (() => '');
    this.current = null;

    closeBtn.addEventListener('click', () => this.onClose());
    this.body.dataset.scroll = '';
    this.root.dataset.noPan = '';
    this.body.addEventListener('click', (e) => {
      const link = e.target.closest('[data-goto]');
      if (link) {
        e.preventDefault();
        this.onNavigate(link.dataset.goto);
        return;
      }
      const mapBtn = e.target.closest('[data-open-map]');
      if (mapBtn) this.onOpenMap(mapBtn.dataset.openMap);
      const backBtn = e.target.closest('[data-close-map]');
      if (backBtn) this.onCloseMap(backBtn.dataset.closeMap);
    });
  }

  show(loc) {
    const changed = this.current?.id !== loc.id;
    this.current = loc;
    const type = typeOf(loc);
    this.root.className = `folio folio--${type.category} folio--t-${loc.type || 'poi'}`;
    if (loc.color) this.root.style.setProperty('--accent', loc.color);
    else this.root.style.removeProperty('--accent');
    this.body.innerHTML = this.render(loc);
    this.root.hidden = false;
    requestAnimationFrame(() => this.root.classList.add('is-open'));
    if (changed) this.body.scrollTop = 0;
  }

  refresh() {
    if (this.current && this.isOpen) {
      const fresh = this.store.get(this.current.id);
      if (fresh) this.show(fresh); else this.hide();
    }
  }

  hide() {
    this.current = null;
    this.root.classList.remove('is-open');
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { if (!this.current) this.root.hidden = true; }, 450);
  }

  get isOpen() { return !!this.current; }

  /* ---------- rendering ---------- */

  /** The leaf for a place. The lore archive asks for it without map controls or editor tools. */
  render(loc, { archive = false } = {}) {
    const cat = categoryOf(loc);
    const era = archive ? '' : this.note(loc);
    const eraNote = era ? `<aside class="folio__era"><p class="folio__era-label">In this era</p><p>${inline(era, this.store)}</p></aside>` : '';
    const parts = [this.header(loc) + eraNote, this.figure(loc), this.facts(loc, cat)];
    for (const key of cat.order) parts.push(this.section(key, loc, cat));
    if (!archive) parts.push(this.mapLink(loc));
    const filled = parts.slice(3).some(Boolean) || this.hasFacts(loc);
    if (!filled) parts.push('<p class="folio__empty">No entries have yet been written for this place.</p>');
    if (!archive) parts.push(this.extras(loc));
    return parts.filter(Boolean).join('');
  }

  header(loc) {
    const type = typeOf(loc);
    const parent = this.store.parentOf(loc);
    const typeLabel = escapeHTML(loc.typeLabel || type.label);
    const where = parent
      ? ` <span class="folio__in">in <a href="#${encodeURIComponent(parent.id)}" data-goto="${escapeHTML(parent.id)}">${escapeHTML(parent.name || parent.id)}</a></span>`
      : '';
    const seal = type.marker === 'label' ? '' : `<span class="folio__seal">${glyphSVG(loc.glyph || type.glyph)}</span>`;
    const aliases = (loc.aliases || []).length
      ? `<p class="folio__aliases">also called ${loc.aliases.map((a) => `<i>${escapeHTML(a)}</i>`).join(', ')}</p>` : '';
    const tags = (loc.tags || []).length
      ? `<ul class="folio__tags">${loc.tags.map((t) => `<li>${escapeHTML(t)}</li>`).join('')}</ul>` : '';
    const summary = loc.summary ? `<p class="folio__summary">${inline(loc.summary, this.store)}</p>` : '';

    return `
      <header class="folio__head">
        ${seal}
        <p class="folio__eyebrow"><span class="folio__type">${typeLabel}</span>${where}</p>
        <h1 class="folio__name">${escapeHTML(loc.name || loc.id)}</h1>
        ${aliases}
        <div class="folio__rule" aria-hidden="true"><span></span></div>
        ${summary}
        ${tags}
      </header>`;
  }

  figure(loc) {
    if (!loc.image) return '';
    const src = typeof loc.image === 'string' ? loc.image : loc.image.src;
    const caption = typeof loc.image === 'object' && loc.image.caption ? `<figcaption>${inline(loc.image.caption, this.store)}</figcaption>` : '';
    return `<figure class="folio__figure"><img src="${escapeHTML(src)}" alt="" loading="lazy">${caption}</figure>`;
  }

  hasFacts(loc) {
    return !!loc.faction || (loc.facts && Object.keys(loc.facts).length > 0);
  }

  facts(loc, cat) {
    const rows = [];
    if (loc.faction) rows.push([cat.factionLabel, loc.faction]);
    if (loc.facts && typeof loc.facts === 'object') {
      for (const [k, v] of Object.entries(loc.facts)) rows.push([k, v]);
    }
    if (!rows.length) return '';
    return `<dl class="folio__facts">${rows.map(([k, v]) =>
      `<div><dt>${escapeHTML(k)}</dt><dd>${inline(String(v), this.store)}</dd></div>`).join('')}</dl>`;
  }

  section(key, loc, cat) {
    switch (key) {
      case 'current':
        return loc.current ? block('At present', prose(loc.current, this.store), 'now') : '';
      case 'description':
        if (!loc.description) return '';
        {
          // A drop capital only suits an opening of some length.
          const first = (Array.isArray(loc.description) ? loc.description[0] : String(loc.description)).split(/\n\s*\n/)[0];
          const cap = first.length > 140 && /^[A-Za-z]/.test(first.trim()) ? ' has-dropcap' : '';
          return `<section class="folio__sec folio__sec--prose${cap}">${prose(loc.description, this.store)}</section>`;
        }
      case 'history':
        return loc.history ? block('History', prose(loc.history, this.store), 'history') : '';
      case 'notes':
        return loc.notes ? block('Margin notes', prose(loc.notes, this.store), 'notes') : '';
      case 'npcs':
        return this.npcs(loc);
      case 'establishments':
        return this.establishments(loc);
      case 'hooks':
        return this.hooks(loc);
      case 'children':
        return this.children(loc, cat);
      case 'sections':
        return (loc.sections || []).map((s) => {
          const basis = BASIS[s.basis];
          const note = basis ? `<p class="folio__basis folio__basis--${s.basis}" title="${escapeHTML(basis.hint)}">${escapeHTML(basis.label)}</p>` : '';
          return block(s.title || '', note + prose(s.text || '', this.store), basis ? `custom folio__sec--${s.basis}` : 'custom');
        }).join('');
      case 'unknown': {
        const list = [].concat(loc.unknown || []).filter(Boolean);
        if (!list.length) return '';
        return block('Still unknown', `<ul class="folio__unknown">${list.map((q) => `<li>${inline(q, this.store)}</li>`).join('')}</ul>`, 'unknown');
      }
      default:
        return '';
    }
  }

  npcs(loc) {
    const list = loc.npcs || [];
    if (!list.length) return '';
    const items = list.map((n) => {
      if (typeof n === 'string') return `<li><span class="who">${inline(n, this.store)}</span></li>`;
      const role = n.role ? `<span class="role">${inline(n.role, this.store)}</span>` : '';
      const status = n.status ? `<span class="status">${escapeHTML(n.status)}</span>` : '';
      const notes = n.notes ? `<p>${inline(n.notes, this.store)}</p>` : '';
      return `<li><span class="who">${escapeHTML(n.name || '')}</span>${role}${status}${notes}</li>`;
    }).join('');
    return block('Notable figures', `<ul class="folio__people">${items}</ul>`, 'people');
  }

  establishments(loc) {
    const list = loc.establishments || [];
    if (!list.length) return '';
    const items = list.map((b) => {
      if (typeof b === 'string') return `<li><span class="who">${inline(b, this.store)}</span></li>`;
      const target = b.id && this.store.get(b.id);
      const name = target
        ? `<a href="#${encodeURIComponent(b.id)}" data-goto="${escapeHTML(b.id)}">${escapeHTML(b.name || target.name)}</a>`
        : escapeHTML(b.name || '');
      const kind = b.kind ? `<span class="role">${escapeHTML(b.kind)}</span>` : '';
      const notes = b.notes ? `<p>${inline(b.notes, this.store)}</p>` : '';
      return `<li><span class="who">${name}</span>${kind}${notes}</li>`;
    }).join('');
    return block('Notable places', `<ul class="folio__people">${items}</ul>`, 'places');
  }

  hooks(loc) {
    const list = loc.hooks || [];
    if (!list.length) return '';
    const groups = new Map();
    for (const h of list) {
      const kind = (typeof h === 'object' && h.kind) || 'event';
      if (!groups.has(kind)) groups.set(kind, []);
      groups.get(kind).push(h);
    }
    const order = [...Object.keys(HOOK_KINDS), ...groups.keys()];
    const seen = new Set();
    let html = '';
    for (const kind of order) {
      if (seen.has(kind) || !groups.has(kind)) continue;
      seen.add(kind);
      const items = groups.get(kind).map((h) => {
        if (typeof h === 'string') return `<li>${inline(h, this.store)}</li>`;
        const status = h.status ? `<span class="status status--${escapeHTML(String(h.status).toLowerCase())}">${escapeHTML(h.status)}</span>` : '';
        const title = h.title ? `<span class="hook__title">${inline(h.title, this.store)}</span>` : '';
        const text = h.text ? `<p>${inline(h.text, this.store)}</p>` : '';
        const resolved = /^(resolved|done|complete|completed|failed|closed)$/i.test(h.status || '') ? ' class="is-resolved"' : '';
        return `<li${resolved}>${title}${status}${text}</li>`;
      }).join('');
      html += `<h3 class="folio__sub">${escapeHTML(HOOK_KINDS[kind] || capitalise(kind))}</h3><ul class="folio__hooks">${items}</ul>`;
    }
    return block('Threads', html, 'hooks');
  }

  children(loc, cat) {
    const kids = this.store.childrenOf(loc);
    if (!kids.length) return '';
    const groups = new Map();
    for (const k of kids) {
      const label = typeOf(k).label;
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(k);
    }
    let html = '';
    for (const [label, items] of groups) {
      html += `<h3 class="folio__sub">${escapeHTML(plural(label, items.length))}</h3><ul class="folio__kids">${items.map((k) => {
        const t = typeOf(k);
        const more = this.store.childrenOf(k).length;
        return `<li><a href="#${encodeURIComponent(k.id)}" data-goto="${escapeHTML(k.id)}">
          <span class="kid__seal">${t.marker === 'label' ? '<span class="kid__dot"></span>' : glyphSVG(k.glyph || t.glyph)}</span>
          <span class="kid__name">${escapeHTML(k.name || k.id)}</span>
          ${k.summary ? `<span class="kid__note">${inline(k.summary, this.store)}</span>` : ''}
          ${more ? `<span class="kid__count">${more}</span>` : ''}
        </a></li>`;
      }).join('')}</ul>`;
    }
    return block(cat.childrenLabel, html, 'kids');
  }

  mapLink(loc) {
    if (!loc.submap || !this.store.map(loc.submap)) return '';
    if (this.getMapId() === loc.submap) {
      const outer = this.store.map(this.store.mapOf(loc));
      return `<button type="button" class="folio__unfold" data-close-map="${escapeHTML(loc.id)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6"/></svg>
        Return to ${escapeHTML(outer?.name || 'the wider map')}</button>`;
    }
    return `<button type="button" class="folio__unfold" data-open-map="${escapeHTML(loc.id)}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/></svg>
      Unfold the map of ${escapeHTML(loc.name || loc.id)}</button>`;
  }
}

/** How sure a passage is. Unmarked text is what play has established. */
const BASIS = {
  reading: { label: "Cartographer's reading", hint: 'Inferred from the map and the lore, not stated in play.' },
  rumour: { label: 'Unconfirmed', hint: 'Hearsay, or what players have claimed. Not established.' },
};

/* ---------- text helpers ---------- */

function block(title, inner, kind) {
  if (!inner) return '';
  const h = title ? `<h2 class="folio__heading"><span>${escapeHTML(title)}</span></h2>` : '';
  return `<section class="folio__sec folio__sec--${kind}">${h}${inner}</section>`;
}

/**
 * A small, safe text format for location fields:
 *   blank line   → new paragraph       - item   → list
 *   **bold**  *italic*  [[id]] or [[id|shown text]] → link to another place
 * Fields may also be arrays of paragraphs.
 */
export function prose(text, store) {
  const src = Array.isArray(text) ? text.join('\n\n') : String(text ?? '');
  return src.trim().split(/\n\s*\n/).map((para) => {
    const lines = para.split('\n');
    if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
      return `<ul class="folio__list">${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*•]\s+/, ''), store)}</li>`).join('')}</ul>`;
    }
    return `<p>${lines.map((l) => inline(l, store)).join('<br>')}</p>`;
  }).join('');
}

export function inline(text, store) {
  let s = escapeHTML(text);
  s = s.replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_, id, label) => {
    const target = store && store.get(id.trim());
    const shown = label || (target ? escapeHTML(target.name) : id);
    return target
      ? `<a href="#${encodeURIComponent(target.id)}" data-goto="${escapeHTML(target.id)}">${shown}</a>`
      : `<span class="broken-link" title="No place with id “${id}”">${shown}</span>`;
  });
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>');
  return s;
}

function capitalise(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function plural(label, n) {
  if (n === 1) return label;
  const irregular = { City: 'Cities', 'Point of interest': 'Points of interest', Ruins: 'Ruins' };
  if (irregular[label]) return irregular[label];
  if (/y$/.test(label) && !/[aeiou]y$/.test(label)) return label.replace(/y$/, 'ies');
  return `${label}s`;
}

