// "Today" board: a small whiteboard-style list for the day. Shown beside the
// Whiteboard and as the alternative to the day calendar on the Grid page — two
// instances, one shared list (TaskStore.todayBoard).
//
// Item shape:
//   { id, kind: 'note' | 'subtask', date: 'YYYY-MM-DD' (the day it's "for"),
//     text?            – notes only
//     done?, doneOn?   – notes keep their own done; subtask items mirror the subtask
//     taskId?, subtaskId? – subtask items (a note becomes one once added to a task)
//     auto?            – put here because the subtask has a calendar block today
//     hidden?          – an auto item you removed today (so it isn't re-added) }
//
// Each day: subtasks with a calendar block today are added (or brought back from an
// earlier day); anything checked off on an earlier day is cleared; anything left
// unchecked from an earlier day stays, greyed out.

import { escapeHtml } from '../utils.js';
import { ymdLocal, parseYmd } from '../core/dates.js';
import { DragController } from '../core/DragController.js';

export const SUBTASK_MIME = 'application/x-timeline-subtask';   // grid rows → board

const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const todayYmd = () => ymdLocal(new Date());
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fmtTime(hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  const hr = h % 12 || 12;
  return `${hr}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
}

export class TodayBoard {
  /**
   * @param {HTMLElement} host
   * @param {TaskStore} store
   * @param {object} opts
   *   onToggleSubtask(taskId, subIndex, checked) → Promise   (asks hours, logs progress…)
   *   pickTask(name, subData, onSaved)   opens the "add to which task?" picker
   */
  constructor(host, store, { onToggleSubtask, pickTask }) {
    this.host = host;
    this.store = store;
    this.onToggleSubtask = onToggleSubtask;
    this.pickTask = pickTask;
    this._day = todayYmd();

    this._build();
    this._bind();
    this.dragger = this._createDragger();

    store.subscribe(() => this.refresh());
    // roll over at midnight even if nothing else happens
    setInterval(() => { if (todayYmd() !== this._day) this.refresh(); }, 60000);
  }

  // ---------- data ----------
  get items() {
    let items = this.store.getTodayBoard();
    if (!Array.isArray(items)) { items = []; this.store.todayBoard = items; }
    return items;
  }

  _find(id) { return this.items.find((i) => i.id === id); }

  _save(opts) { this.store.setTodayBoard(this.items, opts); }

  // live subtask lookup: subtaskId → { task, st, si }
  _subtaskIndex() {
    const map = new Map();
    this.store.getAll().forEach((task) => task.subtasks.forEach((st, si) => map.set(st.id, { task, st, si })));
    return map;
  }

  // Brings the list up to date with today and the real tasks. Returns the lookup.
  _sync() {
    const today = todayYmd();
    const subs = this._subtaskIndex();
    const before = JSON.stringify(this.items);
    let items = this.items;

    // subtask items follow their subtask (gone → removed, done ↔ checked)
    items = items.filter((i) => i.kind !== 'subtask' || subs.has(i.subtaskId));
    items.forEach((i) => {
      if (i.kind !== 'subtask') return;
      const { st } = subs.get(i.subtaskId);
      if (st.done && !i.doneOn) i.doneOn = today;
      if (!st.done) delete i.doneOn;
    });

    // subtasks with a calendar block today, in time order
    const scheduled = [];
    subs.forEach(({ st }) => {
      if (st.done) return;
      const blocks = st.blocks.filter((b) => b.date === today);
      if (blocks.length) scheduled.push({ st, start: blocks.map((b) => b.start || '').sort()[0] });
    });
    scheduled.sort((a, b) => a.start.localeCompare(b.start)).forEach(({ st }) => {
      const existing = items.find((i) => i.kind === 'subtask' && i.subtaskId === st.id);
      if (!existing) {
        const task = subs.get(st.id).task;
        items.push({ id: newId(), kind: 'subtask', taskId: task.id, subtaskId: st.id, date: today, auto: true });
      } else if (existing.date < today) {
        existing.date = today;   // scheduled again today → fresh, not grey
        delete existing.hidden;
      }
    });

    // a new day: clear what was finished before today, and auto items you'd removed
    items = items.filter((i) => !(i.doneOn && i.doneOn < today) && !(i.hidden && i.date < today));

    this.store.todayBoard = items;
    if (JSON.stringify(items) !== before) this.store.setTodayBoard(items, { history: false });
    this._day = today;
    return subs;
  }

  // ---------- rendering ----------
  get isVisible() { return this.host.offsetParent !== null; }

  refresh() {
    if (!this.isVisible || this.dragger.isDragging) return;
    if (this.host.contains(document.activeElement) && document.activeElement.matches('input')) return;
    this.render();
  }

  render() {
    if (this._rendering) return;   // _sync's save notifies the store → refresh → here again
    this._rendering = true;
    try { this._render(); } finally { this._rendering = false; }
  }

  _render() {
    const subs = this._sync();
    const today = todayYmd();
    const d = new Date();
    this.dateEl.textContent = `${DOW[d.getDay()]} · ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;

    const visible = this.items.filter((i) => !i.hidden);
    this.listEl.innerHTML = visible.map((i) => this._itemHtml(i, subs, today)).join('')
      + `<li class="tdb-item tdb-new">
           <span class="tdb-grip" aria-hidden="true"></span>
           <span class="tdb-check is-ghost" aria-hidden="true"></span>
           <input class="tdb-input tdb-new-input" type="text" placeholder="Add something…"
                  aria-label="New item for today">
         </li>`;
    this.host.classList.toggle('is-empty', visible.length === 0);
  }

  _itemHtml(i, subs, today) {
    const stale = i.date < today;
    const staleTag = stale
      ? `<span class="tdb-from" title="Left over from ${escapeHtml(i.date)}">from ${DOW[parseYmd(i.date).getDay()]}</span>`
      : '';

    if (i.kind === 'subtask') {
      const { task, st } = subs.get(i.subtaskId);
      const blockToday = st.blocks.filter((b) => b.date === today).map((b) => b.start).sort()[0];
      const meta = [blockToday ? fmtTime(blockToday) : '', escapeHtml(task.name)].filter(Boolean).join(' · ');
      return `
        <li class="tdb-item is-subtask${st.done ? ' is-done' : ''}${stale ? ' is-stale' : ''}" data-id="${i.id}"
            style="--task-color:${task.color};">
          <span class="tdb-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
          <button class="tdb-check" type="button" role="checkbox" aria-checked="${st.done}"
                  title="${st.done ? 'Mark not done' : 'Check off (marks the subtask done)'}"></button>
          <span class="tdb-dot" aria-hidden="true"></span>
          <span class="tdb-text" title="${escapeHtml(st.name)} — ${escapeHtml(task.name)}">${escapeHtml(st.name)}</span>
          <span class="tdb-meta">${meta}</span>
          ${staleTag}
          <span class="tdb-actions">
            <button class="tdb-del" type="button" title="Remove from today (the subtask stays)">×</button>
          </span>
        </li>`;
    }

    return `
      <li class="tdb-item is-note${i.done ? ' is-done' : ''}${stale ? ' is-stale' : ''}" data-id="${i.id}">
        <span class="tdb-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
        <button class="tdb-check" type="button" role="checkbox" aria-checked="${!!i.done}"
                title="${i.done ? 'Mark not done' : 'Check off'}"></button>
        <input class="tdb-input" type="text" value="${escapeHtml(i.text || '')}" aria-label="Today item">
        ${staleTag}
        <span class="tdb-actions">
          <button class="tdb-add" type="button" title="Add as a subtask to a task"
                  ${(i.text || '').trim() ? '' : 'disabled'}>→ task</button>
          <button class="tdb-del" type="button" title="Delete">×</button>
        </span>
      </li>`;
  }

  _build() {
    this.host.classList.add('today-board');
    this.host.innerHTML = `
      <div class="tdb-paper">
        <div class="tdb-head">
          <span class="tdb-title">Today</span>
          <span class="tdb-date"></span>
        </div>
        <ul class="tdb-list"></ul>
        <div class="tdb-empty-hint">Drag subtasks here, or just write things down</div>
      </div>`;
    this.listEl = this.host.querySelector('.tdb-list');
    this.dateEl = this.host.querySelector('.tdb-date');
  }

  // ---------- events ----------
  _bind() {
    this.listEl.addEventListener('click', (e) => this._onClick(e));
    this.listEl.addEventListener('input', (e) => this._onInput(e));
    this.listEl.addEventListener('keydown', (e) => this._onKeyDown(e));
    this.listEl.addEventListener('focusout', (e) => this._onFocusOut(e));
    this._bindNativeDrop();
  }

  _idOf(el) { return el.closest('.tdb-item')?.dataset.id; }

  async _onClick(e) {
    const item = this._find(this._idOf(e.target));
    if (e.target.closest('.tdb-check')) {
      if (item) await this._toggle(item);
    } else if (e.target.closest('.tdb-del')) {
      if (item) this._remove(item);
    } else if (e.target.closest('.tdb-add')) {
      if (item) this._promote(item);
    }
  }

  async _toggle(item) {
    if (item.kind === 'subtask') {
      const ref = this._subtaskIndex().get(item.subtaskId);
      if (!ref) return;
      await this.onToggleSubtask(ref.task.id, ref.si, !ref.st.done);
      this.render();   // also reverts the box if the hours prompt was cancelled
      return;
    }
    item.done = !item.done;
    if (item.done) item.doneOn = todayYmd(); else delete item.doneOn;
    this._commit();
  }

  _remove(item) {
    // an auto item would just come back on the next sync → hide it for today instead
    if (item.kind === 'subtask' && item.auto && item.date === todayYmd()) item.hidden = true;
    else this.items.splice(this.items.indexOf(item), 1);
    this._commit();
  }

  _promote(item) {
    const name = (item.text || '').trim();
    if (!name) return;
    this.pickTask(name, { name, estHours: '', due: '', wbId: item.id }, (savedId, links = []) => {
      const link = links.find((l) => l.wbId === item.id);
      const live = this._find(item.id);
      if (!link || !live) return;
      Object.assign(live, { kind: 'subtask', taskId: savedId, subtaskId: link.subtaskId });
      delete live.text;
      delete live.done;
      delete live.doneOn;
      this._commit();
    });
  }

  _onInput(e) {
    if (!e.target.classList.contains('tdb-input') || e.target.classList.contains('tdb-new-input')) return;
    const item = this._find(this._idOf(e.target));
    if (!item) return;
    item.text = e.target.value;
    const add = e.target.closest('.tdb-item').querySelector('.tdb-add');
    if (add) add.disabled = !item.text.trim();
    this._save({ coalesce: 'today:' + item.id });   // one undo step per line of typing
  }

  _onKeyDown(e) {
    const input = e.target;
    if (!input.classList.contains('tdb-input') || e.isComposing) return;
    const isNew = input.classList.contains('tdb-new-input');

    if (e.key === 'Enter') {
      e.preventDefault();
      if (isNew) {
        if (!input.value.trim()) return;
        this.items.push({ id: newId(), kind: 'note', text: input.value.trim(), date: todayYmd() });
        this._commit();
        this._focusNew();
      } else {
        // new line right below this one
        const item = this._find(this._idOf(input));
        const line = { id: newId(), kind: 'note', text: '', date: todayYmd() };
        this.items.splice(this.items.indexOf(item) + 1, 0, line);
        this._commit();
        this._focusItem(line.id);
      }
      return;
    }

    if (e.key === 'Backspace' && !isNew && input.value === '') {
      e.preventDefault();
      const item = this._find(this._idOf(input));
      const prev = this._neighbourInput(input, -1);
      this.items.splice(this.items.indexOf(item), 1);
      this._commit();
      if (prev) this._focusItem(prev);
      else this._focusNew();
      return;
    }

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const inputs = [...this.listEl.querySelectorAll('.tdb-input')];
      const next = inputs[inputs.indexOf(input) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (next) { e.preventDefault(); next.focus(); }
    }
  }

  // empty note lines tidy themselves away when you leave them
  _onFocusOut(e) {
    if (!e.target.classList.contains('tdb-input') || e.target.classList.contains('tdb-new-input')) return;
    const item = this._find(this._idOf(e.target));
    setTimeout(() => {
      if (!item || (item.text || '').trim() || this.host.contains(document.activeElement)) return;
      const idx = this.items.indexOf(item);
      if (idx >= 0) { this.items.splice(idx, 1); this._commit(); }
    }, 0);
  }

  _neighbourInput(input, dir) {
    const inputs = [...this.listEl.querySelectorAll('.tdb-input:not(.tdb-new-input)')];
    const el = inputs[inputs.indexOf(input) + dir];
    return el ? this._idOf(el) : null;
  }

  _commit() {
    this._save();
    this.render();
  }

  _focusItem(id) {
    const input = this.listEl.querySelector(`.tdb-item[data-id="${id}"] .tdb-input`);
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  _focusNew() { this.listEl.querySelector('.tdb-new-input')?.focus(); }

  // ---------- adding subtasks from elsewhere ----------
  // put a subtask on today's list (or move it, if it's already there)
  addSubtask(subtaskId, beforeId = null) {
    const ref = this._subtaskIndex().get(subtaskId);
    if (!ref) return;
    let item = this.items.find((i) => i.kind === 'subtask' && i.subtaskId === subtaskId);
    if (item) {
      this.items.splice(this.items.indexOf(item), 1);
      Object.assign(item, { date: todayYmd() });
      delete item.hidden;
    } else {
      item = { id: newId(), kind: 'subtask', taskId: ref.task.id, subtaskId, date: todayYmd() };
    }
    this._insertBefore(item, beforeId);
    this._commit();
  }

  addNote(text, beforeId = null) {
    if (!text.trim()) return;
    this._insertBefore({ id: newId(), kind: 'note', text: text.trim(), date: todayYmd() }, beforeId);
    this._commit();
  }

  _insertBefore(item, beforeId) {
    const at = beforeId ? this.items.findIndex((i) => i.id === beforeId) : -1;
    if (at >= 0) this.items.splice(at, 0, item);
    else this.items.push(item);
  }

  // Whiteboard drag support (pointer drags, see WhiteboardView._updateDropTarget)
  isPointOver(x, y) {
    if (!this.isVisible) return false;
    const r = this.host.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  // y = pointer position to show the drop line at, or null to clear
  previewDrop(y) {
    this.host.classList.toggle('is-drop-target', y !== null);
    this._dropBeforeId = y === null ? null : this._showIndicatorAt(y);
    if (y === null) this._indicator?.remove();
  }

  dropWhiteboardLine(line) {
    const beforeId = this._dropBeforeId;
    this.previewDrop(null);
    const linked = line.linkedSubtaskId && this._subtaskIndex().has(line.linkedSubtaskId);
    if (linked) this.addSubtask(line.linkedSubtaskId, beforeId);
    else this.addNote(line.text || '', beforeId);
  }

  // draws the drop line before the row under y; returns that row's item id (null = end)
  _showIndicatorAt(y) {
    if (!this._indicator) {
      this._indicator = document.createElement('li');
      this._indicator.className = 'tdb-drop-indicator';
    }
    const rows = [...this.listEl.querySelectorAll('.tdb-item:not(.tdb-new):not(.tdb-dragging)')];
    const target = rows.find((r) => {
      const box = r.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    this.listEl.insertBefore(this._indicator, target || this.listEl.querySelector('.tdb-new'));
    return target ? target.dataset.id : null;
  }

  // Grid subtask rows use native drag & drop (dataTransfer carries the subtask id)
  _bindNativeDrop() {
    const accepts = (e) => [...(e.dataTransfer?.types || [])].includes(SUBTASK_MIME);
    this.host.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      this.previewDrop(e.clientY);
    });
    this.host.addEventListener('dragleave', (e) => {
      if (!this.host.contains(e.relatedTarget)) this.previewDrop(null);
    });
    this.host.addEventListener('drop', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      const beforeId = this._dropBeforeId;
      this.previewDrop(null);
      try {
        const { subtaskId } = JSON.parse(e.dataTransfer.getData(SUBTASK_MIME));
        this.addSubtask(subtaskId, beforeId);
      } catch { /* not ours */ }
    });
  }

  // ---------- reorder (pointer drag on ⋮⋮) ----------
  _createDragger() {
    return new DragController(this.listEl, {
      handle: '.tdb-item:not(.tdb-new) .tdb-grip',
      capturePointer: true,
      bodyClass: 'tdb-is-dragging',
      cancelOnEscape: true,
      blockTouchScroll: true,
      onStart: (grip) => {
        const row = grip.closest('.tdb-item');
        const item = this._find(row?.dataset.id);
        if (!item) return null;
        document.activeElement?.blur?.();
        row.classList.add('tdb-dragging');
        return { item, row };
      },
      onMove: (d, x, y) => { d.beforeId = this._showIndicatorAt(y); },
      onEnd: (d, cancelled) => {
        this._indicator?.remove();
        d.row.classList.remove('tdb-dragging');
        if (cancelled || d.beforeId === d.item.id) { this.render(); return; }
        this.items.splice(this.items.indexOf(d.item), 1);
        this._insertBefore(d.item, d.beforeId);
        this._commit();
      },
    });
  }
}
