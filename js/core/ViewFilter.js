// "Show…" view filter: a pill button + dropdown of colored, counted options that
// decides which subtasks a view displays. Used by the Grid and the Planner backlog
// so both look and behave the same. Styles live in css/viewfilter.css.

import { startOfDay, parseYmd } from './dates.js';

const DAY_MS = 86400000;

// "⚡ Quick tasks": estimate at or under this many hours. Typeable in the menu and
// shared by every filter on the page, so the Grid and Planner agree.
const QUICK_HOURS_DEFAULT = 0.5;
const QUICK_HOURS_KEY = 'quickTaskHours';
let quickHours = QUICK_HOURS_DEFAULT;
try {
  const saved = parseFloat(localStorage.getItem(QUICK_HOURS_KEY));
  if (saved > 0) quickHours = saved;
} catch { /* storage unavailable */ }

export function daysLeft(st) {
  if (!st.due) return null;
  const due = parseYmd(st.due);
  if (!due) return null;
  return Math.round((startOfDay(due) - startOfDay(new Date())) / DAY_MS);
}

// `test(st, daysLeft)` decides whether a subtask is visible; daysLeft is null
// when there's no due date. `group` draws separators in the menu.
export const VIEW_MODES = [
  { id: 'open',    group: 0, icon: '○',  color: 'var(--accent)',
    label: 'All open', hint: 'Everything not yet done (default)',
    test: (st) => !st.done },
  { id: 'all',     group: 0, icon: '◉',  color: 'var(--c-gray-500)',
    label: 'Everything', hint: 'Includes completed',
    test: () => true },
  { id: 'done',    group: 0, icon: '✓',  color: 'var(--green)',
    label: 'Only completed', hint: 'Finished subtasks',
    test: (st) => st.done },

  { id: 'today',   group: 1, icon: '☀',  color: 'var(--c-yellow)',
    label: 'Due today', hint: 'Open, due today',
    test: (st, d) => !st.done && d === 0 },
  { id: 'week',    group: 1, icon: '📅', color: 'var(--c-orange-700)',
    label: 'Due this week', hint: 'Open, due in the next 7 days',
    test: (st, d) => !st.done && d !== null && d >= 0 && d <= 6 },
  { id: 'overdue', group: 1, icon: '⚠',  color: 'var(--danger)',
    label: 'Overdue', hint: 'Open, past their due date',
    test: (st, d) => !st.done && d !== null && d < 0 },

  { id: 'quick',   group: 2, icon: '⚡', color: 'var(--c-gold-300)',
    label: 'Quick tasks', hours: true,
    get hint() { return `Open, estimated ${quickHours}h or less`; },
    test: (st) => !st.done && st.estHoursNum > 0 && st.estHoursNum <= quickHours },
  { id: 'unsched', group: 2, icon: '⏰', color: 'var(--clock-pending-border)',
    label: 'Needs scheduling', hint: 'Estimated hours not yet on the calendar',
    test: (st) => !st.done && !st.waiting && st.remainingHours > 0 },
  { id: 'waiting', group: 2, icon: '🏓', color: 'var(--c-blue-dark)',
    label: 'Waiting on others', hint: 'Ball in their court',
    test: (st) => !st.done && st.waiting },
  { id: 'nodate',  group: 2, icon: '∅',  color: 'var(--c-gray-400)',
    label: 'No due date', hint: 'Open, no due date set',
    test: (st, d) => !st.done && d === null },
];

export const DEFAULT_VIEW_MODE = 'open';

export class ViewFilter {
  /**
   * @param {HTMLElement} host   empty element the button + menu are built into
   * @param {object} opts
   *   modes      ids to offer (default: all)
   *   storageKey localStorage key for the chosen mode
   *   title      heading at the top of the menu
   *   onChange   called after the mode or the quick-hours number changes
   */
  constructor(host, { modes = VIEW_MODES.map((m) => m.id), storageKey,
                      title = 'Show subtasks', onChange = () => {} } = {}) {
    this.host = host;
    this.modes = VIEW_MODES.filter((m) => modes.includes(m.id));
    this.storageKey = storageKey;
    this.title = title;
    this.onChange = onChange;
    this._keepMenu = false;

    this.modeId = DEFAULT_VIEW_MODE;
    try {
      const saved = storageKey && localStorage.getItem(storageKey);
      if (saved && this.modes.some((m) => m.id === saved)) this.modeId = saved;
    } catch { /* storage unavailable */ }

    this._build();
    this._bind();
  }

  get mode() {
    return this.modes.find((m) => m.id === this.modeId) || this.modes[0];
  }

  get isDefault() {
    return this.mode.id === DEFAULT_VIEW_MODE;
  }

  matches(st) {
    return this.mode.test(st, daysLeft(st));
  }

  setMode(id, { keepMenu = false } = {}) {
    if (!this.modes.some((m) => m.id === id)) id = DEFAULT_VIEW_MODE;
    this.modeId = id;
    try { if (this.storageKey) localStorage.setItem(this.storageKey, id); } catch {}
    this._keepMenu = keepMenu;
    this.onChange(this.mode);
    this._keepMenu = false;
  }

  reset() {
    this.setMode(DEFAULT_VIEW_MODE);
  }

  // "Nothing matches" message for the view to show in place of its list
  emptyHtml() {
    const m = this.mode;
    return `<div class="vf-empty">
        <span class="vf-empty-icon" style="color:${m.color};">${m.icon}</span>
        Nothing matches “${m.label}”.
        <button type="button" class="vf-empty-reset">Show all open</button>
      </div>`;
  }

  // Redraws the button (icon, label, color) and the menu with live counts
  refresh(subtasks) {
    const mode = this.mode;
    this.host.style.setProperty('--vf-color', mode.color);
    this.host.classList.toggle('active', !this.isDefault);

    this.iconEl.textContent = mode.icon;
    this.labelEl.textContent = this.isDefault ? 'Show…' : `Showing: ${mode.label}`;
    this.btn.title = this.isDefault
      ? 'Choose which subtasks to show'
      : `${mode.label} — ${mode.hint}. Click to change.`;

    const subs = subtasks.map((st) => [st, daysLeft(st)]);
    const countFor = (m) => subs.filter(([st, d]) => m.test(st, d)).length;

    // While the user is typing hours, patch counts/active state in place so the
    // number field keeps focus
    if (this._keepMenu && this.menu.querySelector('.vf-item')) {
      this.menu.querySelectorAll('.vf-item').forEach((el) => {
        const m = this.modes.find((x) => x.id === el.dataset.mode);
        const n = countFor(m);
        const active = m.id === mode.id;
        el.classList.toggle('active', active);
        el.classList.toggle('empty', n === 0);
        el.setAttribute('aria-checked', String(active));
        el.querySelector('.vf-item-count').textContent = n;
        el.querySelector('.vf-item-check').textContent = active ? '✓' : '';
      });
      return;
    }

    let lastGroup = this.modes[0]?.group;
    this.menu.innerHTML = `<div class="vf-menu-title">${this.title}</div>` + this.modes.map((m) => {
      const n = countFor(m);
      const sep = m.group !== lastGroup ? '<div class="vf-sep" role="separator"></div>' : '';
      lastGroup = m.group;
      const active = m.id === mode.id;
      const hint = m.hours
        ? `<span class="vf-item-hint vf-hours">Open, estimated ≤
             <input class="vf-hours-input" type="number" min="0" step="0.25"
                    inputmode="decimal" value="${quickHours}" aria-label="Max hours"> h</span>`
        : `<span class="vf-item-hint">${m.hint}</span>`;
      return `${sep}<div tabindex="0" role="menuitemradio" aria-checked="${active}"
          class="vf-item${active ? ' active' : ''}${n === 0 ? ' empty' : ''}"
          data-mode="${m.id}" style="--vf-color:${m.color};">
          <span class="vf-item-icon">${m.icon}</span>
          <span class="vf-item-text">
            <span class="vf-item-label">${m.label}</span>
            ${hint}
          </span>
          <span class="vf-item-count">${n}</span>
          <span class="vf-item-check">${active ? '✓' : ''}</span>
        </div>`;
    }).join('');
  }

  // ----- internals -----

  _build() {
    this.host.classList.add('view-filter');
    this.host.innerHTML = `
      <button class="vf-btn" type="button" aria-haspopup="menu" aria-expanded="false">
        <span class="vf-icon">○</span>
        <span class="vf-label">Show…</span>
        <span class="vf-caret">▾</span>
      </button>
      <div class="vf-menu" role="menu" hidden></div>`;
    this.btn = this.host.querySelector('.vf-btn');
    this.iconEl = this.host.querySelector('.vf-icon');
    this.labelEl = this.host.querySelector('.vf-label');
    this.menu = this.host.querySelector('.vf-menu');
  }

  _setOpen(open) {
    this.menu.hidden = !open;
    this.btn.setAttribute('aria-expanded', String(open));
    this.host.classList.toggle('open', open);
    if (open) {
      this._position();
      this.menu.querySelector('.vf-item.active')?.focus({ preventScroll: true });
    }
  }

  // The menu is position:fixed so scrolling/clipping containers (the Planner's
  // backlog strip) can't cut it off. Opens downward, or upward if there's no room.
  _position() {
    const gap = 6, margin = 8;
    const r = this.btn.getBoundingClientRect();
    const menuW = this.menu.offsetWidth;
    const left = Math.max(margin, Math.min(r.left - 8, window.innerWidth - menuW - margin));
    this.menu.style.left = `${left}px`;

    const below = window.innerHeight - r.bottom - gap - margin;
    const above = r.top - gap - margin;
    const natural = this.menu.scrollHeight;
    const up = natural > below && above > below;
    this.menu.style.maxHeight = `${Math.max(160, up ? above : below)}px`;
    this.menu.style.top = up ? 'auto' : `${r.bottom + gap}px`;
    this.menu.style.bottom = up ? `${window.innerHeight - r.top + gap}px` : 'auto';
  }

  _choose(item) {
    this.setMode(item.dataset.mode);
    this._setOpen(false);
    this.btn.focus();
  }

  _bind() {
    this.btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._setOpen(this.menu.hidden);
    });

    this.menu.addEventListener('click', (e) => {
      if (e.target.closest('.vf-hours')) return;   // typing a number, not choosing
      const item = e.target.closest('.vf-item');
      if (item) this._choose(item);
    });

    // Typing in the Quick tasks number switches to that view and filters live
    this.menu.addEventListener('input', (e) => {
      if (!e.target.classList.contains('vf-hours-input')) return;
      const x = parseFloat(e.target.value);
      if (!(x > 0)) return;
      quickHours = x;
      try { localStorage.setItem(QUICK_HOURS_KEY, String(x)); } catch {}
      this.setMode('quick', { keepMenu: true });
    });

    this.menu.addEventListener('keydown', (e) => {
      if (e.target.classList.contains('vf-hours-input')) {
        if (e.key === 'Enter') { e.preventDefault(); this._choose(e.target.closest('.vf-item')); }
        return;   // leave arrow keys to the number field
      }
      if (e.key === 'Enter' || e.key === ' ') {
        const item = e.target.closest('.vf-item');
        if (item) { e.preventDefault(); this._choose(item); }
        return;
      }
      const items = [...this.menu.querySelectorAll('.vf-item')];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      if (e.key === 'ArrowUp')   { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    });

    document.addEventListener('click', (e) => {
      if (!this.menu.hidden && !this.host.contains(e.target)) this._setOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.menu.hidden) { this._setOpen(false); this.btn.focus(); }
    });
    window.addEventListener('resize', () => { if (!this.menu.hidden) this._position(); });
    // Fixed menus don't follow scrolling, so close on any outside scroll
    document.addEventListener('scroll', (e) => {
      if (!this.menu.hidden && !this.menu.contains(e.target)) this._setOpen(false);
    }, true);
  }
}
