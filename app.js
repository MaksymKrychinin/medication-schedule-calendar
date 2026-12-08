'use strict';

(() => {
  /* ================================================================ constants */
  const STORAGE_KEY = 'medication-calendar-v1';
  const BACKUP_KEY = 'medication-calendar-last-backup';
  const APP_ID = 'medication-schedule-calendar';
  const EXPORT_VERSION = 2;
  const LIMITS = { name: 80, dose: 60, note: 120, records: 1000, fileBytes: 2 * 1024 * 1024 };
  const FIELDS = ['name', 'dose', 'time', 'start', 'end', 'note'];
  const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
  const CSV_HEADERS = ['Назва', 'Дозування', 'Час', 'Почати з', 'Завершити', 'Примітка', 'id'];

  /* ================================================================ dom helpers */
  const $ = id => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const icon = (name, className = 'icon') => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  };
  const clone = value => (typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)));
  const isPlainObject = value => value != null && typeof value === 'object' && !Array.isArray(value);

  /* ================================================================ dates */
  const pad = n => String(n).padStart(2, '0');
  const toKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const parseKey = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
  const isValidKey = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toKey(parseKey(value)) === value;
  const addDays = (key, n) => { const d = parseKey(key); d.setDate(d.getDate() + n); return toKey(d); };
  const addMonths = (key, n) => {
    const d = parseKey(key);
    const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
    return toKey(new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last)));
  };
  const daysBetween = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 86400000);
  const monthStart = key => { const d = parseKey(key); return new Date(d.getFullYear(), d.getMonth(), 1); };
  const todayKey = () => toKey(new Date());
  const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  const fmt = {
    month: new Intl.DateTimeFormat('uk-UA', { month: 'long', year: 'numeric' }),
    weekday: new Intl.DateTimeFormat('uk-UA', { weekday: 'long' }),
    dayMonth: new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long' }),
    dayMonthYear: new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' }),
    full: new Intl.DateTimeFormat('uk-UA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    short: new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short' }),
    shortYear: new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short', year: 'numeric' }),
    relative: new Intl.RelativeTimeFormat('uk', { numeric: 'auto' }),
  };
  const sameYear = key => parseKey(key).getFullYear() === new Date().getFullYear();
  const shortDate = key => (sameYear(key) ? fmt.short : fmt.shortYear).format(parseKey(key));
  const longDate = key => (sameYear(key) ? fmt.dayMonth : fmt.dayMonthYear).format(parseKey(key));
  const capitalize = s => s.charAt(0).toUpperCase() + s.slice(1);

  const pluralRules = new Intl.PluralRules('uk');
  const WORDS = {
    med: { one: 'препарат', few: 'препарати', many: 'препаратів', other: 'препарату' },
    mark: { one: 'відмітка', few: 'відмітки', many: 'відміток', other: 'відмітки' },
    day: { one: 'день', few: 'дні', many: 'днів', other: 'дня' },
    dose: { one: 'прийом', few: 'прийоми', many: 'прийомів', other: 'прийому' },
    row: { one: 'запис', few: 'записи', many: 'записів', other: 'запису' },
  };
  const plural = (n, word) => `${n} ${WORDS[word][pluralRules.select(n)] ?? WORDS[word].many}`;

  /* ================================================================ normalising records (shared by storage + import) */
  const FIELD_ALIASES = {
    name: ['name', 'назва', 'назва ліків', 'ліки', 'препарат', 'medicine', 'medication', 'drug', 'title'],
    dose: ['dose', 'dosage', 'дозування', 'доза'],
    time: ['time', 'час', 'час прийому'],
    start: ['start', 'start date', 'startdate', 'from', 'початок', 'почати з', 'дата початку', 'з'],
    end: ['end', 'end date', 'enddate', 'to', 'until', 'кінець', 'завершити', 'завершення', 'дата завершення', 'до'],
    note: ['note', 'notes', 'comment', 'примітка', 'примітки', 'коментар'],
    id: ['id'],
  };
  const normalizeHeader = h => String(h ?? '')
    .replace(/^\uFEFF/, '').toLowerCase()
    .replace(/\(.*?\)/g, '').replace(/[*’'`"]/g, '')
    .replace(/[_\s]+/g, ' ').trim();
  const ALIAS_LOOKUP = new Map(Object.entries(FIELD_ALIASES).flatMap(([field, names]) => names.map(n => [n, field])));
  const fieldFor = header => ALIAS_LOOKUP.get(normalizeHeader(header));

  const cleanText = value => {
    if (value == null || typeof value === 'object') return '';
    let s = String(value).replace(/\s+/g, ' ').trim();
    if (/^'[=+\-@]/.test(s)) s = s.slice(1); // undo spreadsheet formula guard
    return s;
  };
  const shorten = (s, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  function normalizeTime(value) {
    const s = cleanText(value);
    const m = s.match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
    if (!m) return null;
    const h = Number(m[1]), min = Number(m[2]);
    return h <= 23 && min <= 59 ? `${pad(h)}:${pad(min)}` : null;
  }

  function normalizeDate(value) {
    const s = cleanText(value);
    let m, y, mo, d;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/))) [, y, mo, d] = m;
    else if ((m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/))) [, d, mo, y] = m;
    else return null;
    const key = `${y}-${pad(Number(mo))}-${pad(Number(d))}`;
    return isValidKey(key) ? key : null;
  }

  const cleanId = value => {
    const s = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
    return ID_PATTERN.test(s) ? s : '';
  };

  /** Validates one raw record. Returns { med, srcKey, has } or { error }. */
  function normalizeRecord(raw, has, label) {
    const problems = [];
    const name = cleanText(raw.name);
    const dose = cleanText(raw.dose);
    const note = cleanText(raw.note);
    const time = normalizeTime(raw.time);
    const start = normalizeDate(raw.start);
    const endText = cleanText(raw.end);
    const end = endText ? normalizeDate(endText) : '';

    if (!name) problems.push('не вказано назву');
    else if (name.length > LIMITS.name) problems.push(`назва довша за ${LIMITS.name} символів`);
    if (dose.length > LIMITS.dose) problems.push(`дозування довше за ${LIMITS.dose} символів`);
    if (note.length > LIMITS.note) problems.push(`примітка довша за ${LIMITS.note} символів`);
    if (!time) problems.push(cleanText(raw.time) ? `незрозумілий час «${shorten(cleanText(raw.time))}» (потрібно ГГ:ХХ)` : 'не вказано час');
    if (!start) problems.push(cleanText(raw.start) ? `незрозуміла дата початку «${shorten(cleanText(raw.start))}»` : 'не вказано дату початку');
    if (end === null) problems.push(`незрозуміла дата завершення «${shorten(endText)}»`);
    else if (end && start && end < start) problems.push('дата завершення раніше за дату початку');

    if (problems.length) {
      const who = name ? ` («${shorten(name, 30)}»)` : '';
      return { error: `${label}${who}: ${problems.join('; ')}.` };
    }
    const srcKey = raw.id == null ? '' : String(raw.id);
    return { med: { name, dose, time, start, end: end || '', note }, srcKey, id: cleanId(raw.id), has };
  }

  /** Turns parsed JSON (array or object) into import items. */
  function readJSONData(data) {
    let list = null, completed = null;
    if (Array.isArray(data)) list = data;
    else if (isPlainObject(data)) {
      list = [data.medicines, data.medications, data.items].find(Array.isArray) ?? null;
      completed = isPlainObject(data.completed) ? data.completed : null;
    }
    if (!list) return { fatal: 'Не знайдено списку ліків. Очікується масив записів або об’єкт із полем «medicines».' };
    if (list.length > LIMITS.records) return { fatal: `Забагато записів: ${list.length}. Максимум — ${LIMITS.records}.` };

    const items = [], errors = [];
    list.forEach((entry, index) => {
      if (!isPlainObject(entry)) { errors.push(`Запис ${index + 1}: має бути об’єктом.`); return; }
      const raw = {}, has = new Set();
      for (const [key, value] of Object.entries(entry)) {
        const field = fieldFor(key);
        if (field && raw[field] === undefined) { raw[field] = value; if (field !== 'id') has.add(field); }
      }
      const result = normalizeRecord(raw, has, `Запис ${index + 1}`);
      if (result.error) errors.push(result.error); else items.push(result);
    });
    return { items, errors, completed, total: list.length };
  }

  /** Decides what each imported item becomes, given the medicines that already exist. */
  function planImport(parsed, existing) {
    const byId = new Map(existing.map(m => [m.id, m]));
    const bySignature = new Map(existing.map(m => [signature(m), m]));
    const usedIds = new Set(existing.map(m => m.id));
    const matched = new Set();
    const idMap = new Map();
    const rows = [];
    const counts = { new: 0, update: 0, same: 0 };

    for (const item of parsed.items || []) {
      let target = (item.id && byId.get(item.id)) || bySignature.get(signature(item.med));
      if (target && matched.has(target.id)) target = null;
      let med, status;
      if (target) {
        matched.add(target.id);
        med = { ...target };
        for (const field of FIELDS) if (item.has.has(field)) med[field] = item.med[field];
        status = FIELDS.every(f => (target[f] || '') === (med[f] || '')) ? 'same' : 'update';
      } else {
        const id = item.id && !usedIds.has(item.id) ? item.id : newId();
        usedIds.add(id);
        med = { id, ...item.med };
        status = 'new';
      }
      if (item.srcKey && !idMap.has(item.srcKey)) idMap.set(item.srcKey, med.id);
      counts[status]++;
      rows.push({ med, status });
    }

    const completed = {};
    let marks = 0, newMarks = 0;
    if (isPlainObject(parsed.completed)) {
      for (const [day, entries] of Object.entries(parsed.completed)) {
        const key = normalizeDate(day);
        if (!key || !isPlainObject(entries)) continue;
        for (const [srcKey, value] of Object.entries(entries)) {
          const id = idMap.get(srcKey);
          if (!id || !(value === true || value === 1 || value === 'true')) continue;
          (completed[key] ||= {})[id] = true;
          marks++;
          if (!(existing.length && state.completed[key]?.[id] === true)) newMarks++;
        }
      }
    }
    return { rows, counts, completed, marks, newMarks };
  }

  const signature = m => `${m.name.toLocaleLowerCase('uk')}|${m.time}|${m.start}`;
  const newId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

  /* ================================================================ state */
  let state = loadState();
  let selectedKey = todayKey();
  let visibleMonth = monthStart(selectedKey);
  let lastToday = selectedKey;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { medicines: [], completed: {} };
      const parsed = readJSONData(JSON.parse(raw));
      if (parsed.fatal) return { medicines: [], completed: {} };
      const plan = planImport(parsed, []);
      return { medicines: plan.rows.map(r => r.med), completed: plan.completed };
    } catch {
      return { medicines: [], completed: {} };
    }
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch {
      toast('Не вдалося зберегти зміни в браузері. Можливо, сховище переповнене або вимкнене.', { error: true });
      return false;
    }
  }

  const scheduledOn = (m, key) => key >= m.start && (!m.end || key <= m.end);
  const byTime = (a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name, 'uk');
  const medsFor = key => state.medicines.filter(m => scheduledOn(m, key)).sort(byTime);
  const isTaken = (key, id) => state.completed[key]?.[id] === true;
  function setTaken(key, id, value) {
    if (value) (state.completed[key] ||= {})[id] = true;
    else if (state.completed[key]) {
      delete state.completed[key][id];
      if (!Object.keys(state.completed[key]).length) delete state.completed[key];
    }
  }
  function doseStatus(key, m, today = todayKey(), now = nowTime()) {
    if (isTaken(key, m.id)) return 'done';
    if (key < today) return 'missed';
    if (key > today) return 'future';
    return m.time <= now ? 'overdue' : 'pending';
  }
  function medStatus(m, today = todayKey()) {
    if (m.start > today) return 'upcoming';
    if (m.end && m.end < today) return 'finished';
    return 'active';
  }

  /** Mutates state with an undo toast. */
  function commit(message, mutate, { undo = true } = {}) {
    const snapshot = clone(state);
    mutate();
    if (!persist()) { state = snapshot; render(); return; }
    render();
    if (message) {
      toast(message, undo ? {
        action: 'Скасувати',
        onAction: () => { state = snapshot; persist(); render(); toast('Зміни скасовано'); },
      } : {});
    }
  }

  /* ================================================================ calendar */
  function renderCalendar() {
    const today = todayKey(), now = nowTime();
    const year = visibleMonth.getFullYear(), month = visibleMonth.getMonth();
    const parts = fmt.month.formatToParts(visibleMonth);
    const part = type => parts.find(p => p.type === type)?.value ?? '';
    $('month-title').textContent = capitalize(`${part('month')} ${part('year')}`.trim()); // «Грудень 2026», without «р.»

    const offset = (visibleMonth.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells = Math.ceil((offset + daysInMonth) / 7) * 7;
    const selectedVisible = parseKey(selectedKey).getMonth() === month && parseKey(selectedKey).getFullYear() === year;
    const focusKey = selectedVisible ? selectedKey : toKey(visibleMonth);
    let monthTotal = 0, monthTaken = 0, monthPlanned = 0;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < cells; i++) {
      const date = new Date(year, month, 1 - offset + i);
      const key = toKey(date);
      const outside = date.getMonth() !== month;
      const meds = medsFor(key);
      const statuses = meds.map(m => doseStatus(key, m, today, now));
      const taken = statuses.filter(s => s === 'done').length;
      if (!outside) {
        if (key <= today) { monthTotal += meds.length; monthTaken += taken; } else monthPlanned += meds.length;
      }

      const button = el('button', 'day');
      button.type = 'button';
      button.dataset.key = key;
      button.tabIndex = key === focusKey ? 0 : -1;
      button.classList.toggle('outside', outside);
      button.classList.toggle('today', key === today);
      button.classList.toggle('selected', key === selectedKey);
      button.classList.toggle('complete', meds.length > 0 && taken === meds.length);
      button.setAttribute('aria-pressed', String(key === selectedKey));
      if (key === today) button.setAttribute('aria-current', 'date');
      const summary = meds.length ? `, прийнято ${taken} з ${meds.length}` : '';
      button.setAttribute('aria-label', `${capitalize(fmt.full.format(date))}${key === today ? ' (сьогодні)' : ''}${summary}`);

      button.append(el('span', 'day-number', date.getDate()));
      if (meds.length) {
        const dots = el('span', 'dots');
        dots.setAttribute('aria-hidden', 'true');
        statuses.slice(0, 4).forEach(s => dots.append(el('i', `dot ${s === 'overdue' ? 'pending' : s}`)));
        if (meds.length > 4) dots.append(el('span', 'more', `+${meds.length - 4}`));
        button.append(dots);
      }
      frag.append(button);
    }
    $('calendar-days').replaceChildren(frag);

    const stats = $('month-stats');
    stats.replaceChildren();
    if (monthTotal) {
      const pct = Math.round((monthTaken / monthTotal) * 100);
      stats.append('Прийнято ', el('strong', '', `${monthTaken} з ${monthTotal}`), ` (${pct}%)`);
    } else if (monthPlanned) {
      stats.textContent = `Заплановано ${plural(monthPlanned, 'dose')}`;
    }
  }

  function selectDay(key, { focus = false } = {}) {
    selectedKey = key;
    const target = monthStart(key);
    if (target.getTime() !== visibleMonth.getTime()) visibleMonth = target;
    render();
    if (focus) document.querySelector(`.day[data-key="${key}"]`)?.focus();
  }

  function shiftMonth(n) {
    visibleMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + n, 1);
    renderCalendar();
  }

  /* ================================================================ doses for the selected day */
  let doseSignature = '';

  function renderDoses() {
    const today = todayKey(), now = nowTime();
    const key = selectedKey;
    const meds = medsFor(key);
    const statuses = meds.map(m => doseStatus(key, m, today, now));
    doseSignature = `${key}|${statuses.join()}`;

    const diff = daysBetween(today, key);
    const relative = { [-1]: 'Вчора', 0: 'Сьогодні', 1: 'Завтра' }[diff];
    $('day-title').textContent = relative ?? capitalize(fmt.weekday.format(parseKey(key)));
    $('selected-date').textContent = relative ? `${fmt.weekday.format(parseKey(key))}, ${longDate(key)}` : longDate(key);

    const taken = statuses.filter(s => s === 'done').length;
    $('progress').hidden = !meds.length;
    $('progress-bar').style.width = meds.length ? `${(taken / meds.length) * 100}%` : '0';
    $('progress-text').textContent = meds.length && taken === meds.length ? `Усе прийнято · ${taken} з ${meds.length}` : `Прийнято ${taken} з ${meds.length}`;
    $('mark-all').hidden = !(key <= today && meds.length > 1 && taken < meds.length);

    const list = $('dose-list');
    list.replaceChildren();

    if (!state.medicines.length) {
      const empty = el('div', 'empty');
      empty.append(icon('pill', 'icon icon-lg'), el('strong', '', 'Графік поки порожній'),
        el('span', '', 'Додайте ліки — і календар покаже, що й коли прийняти.'));
      const actions = el('div', 'empty-actions');
      const add = el('button', 'btn btn-primary btn-sm');
      add.type = 'button';
      add.append(icon('plus'), 'Додати ліки');
      add.addEventListener('click', () => openForm());
      const imp = el('button', 'btn btn-secondary btn-sm');
      imp.type = 'button';
      imp.append(icon('upload'), 'Імпортувати');
      imp.addEventListener('click', () => openData());
      actions.append(add, imp);
      empty.append(actions);
      list.append(empty);
      return;
    }
    if (!meds.length) {
      const empty = el('div', 'empty');
      empty.append(icon('sun', 'icon icon-lg'), el('strong', '', 'Вільний день'), el('span', '', 'На цей день прийом ліків не заплановано.'));
      list.append(empty);
      return;
    }

    meds.forEach((m, i) => {
      const status = statuses[i];
      const row = el('label', `dose ${status === 'done' ? 'taken' : status}`);
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.checked = status === 'done';
      checkbox.dataset.id = m.id;
      checkbox.setAttribute('aria-label', `${m.name}, ${m.time}${m.dose ? `, ${m.dose}` : ''}`);
      checkbox.addEventListener('change', () => {
        setTaken(key, m.id, checkbox.checked);
        if (!persist()) setTaken(key, m.id, !checkbox.checked);
        render();
        document.querySelector(`.dose input[data-id="${CSS.escape(m.id)}"]`)?.focus();
      });
      const check = el('span', 'check');
      check.append(icon('check'));
      const info = el('span', 'dose-info');
      info.append(el('span', 'dose-name', m.name));
      const detail = [m.dose, m.note].filter(Boolean).join(' · ');
      if (detail) info.append(el('span', 'dose-detail', detail));
      row.append(checkbox, check, el('span', 'dose-time', m.time), info);
      if (status === 'missed') row.append(el('span', 'tag tag-missed', 'Пропущено'));
      if (status === 'overdue') row.append(el('span', 'tag tag-overdue', 'Час прийняти'));
      list.append(row);
    });
  }

  /* ================================================================ medicine list */
  function renderMedicines() {
    const today = todayKey();
    const list = $('medicine-list');
    list.replaceChildren();
    $('meds-count').hidden = !state.medicines.length;
    $('meds-count').textContent = state.medicines.length;

    if (!state.medicines.length) {
      list.append(el('p', 'empty', 'Тут з’являться ваші ліки.'));
      return;
    }

    const groups = { active: [], upcoming: [], finished: [] };
    state.medicines.forEach(m => groups[medStatus(m, today)].push(m));
    const titles = { active: 'Приймаю зараз', upcoming: 'Заплановано', finished: 'Завершено' };

    for (const [status, meds] of Object.entries(groups)) {
      if (!meds.length) continue;
      meds.sort(byTime);
      let group, body;
      if (status === 'finished') {
        group = el('details', 'med-group');
        group.append(el('summary', 'med-group-title', `${titles[status]} · ${meds.length}`));
        body = group;
      } else {
        group = el('div', 'med-group');
        if (groups.active.length && (groups.upcoming.length || groups.finished.length) || status !== 'active') {
          group.append(el('h3', 'med-group-title', titles[status]));
        }
        body = group;
      }
      meds.forEach(m => body.append(medicineRow(m, status, today)));
      list.append(group);
    }
  }

  function medicineRow(m, status, today) {
    const row = el('button', `med-row ${status}`);
    row.type = 'button';
    row.setAttribute('aria-label', `Редагувати: ${m.name}`);
    const iconBox = el('span', 'med-icon');
    iconBox.append(icon('pill'));
    const meta = el('span', 'med-meta');
    meta.append(el('strong', '', m.name), el('span', '', [m.time, m.dose, m.note].filter(Boolean).join(' · ')));
    let range;
    if (status === 'finished') range = `${shortDate(m.start)} – ${shortDate(m.end)}`;
    else if (status === 'upcoming') range = `Почнеться ${shortDate(m.start)}${m.end ? ` · до ${shortDate(m.end)}` : ''}`;
    else if (m.end) range = `До ${shortDate(m.end)} · ще ${plural(daysBetween(today, m.end) + 1, 'day')}`;
    else range = `Щодня з ${shortDate(m.start)}`;
    meta.append(el('span', '', range));
    const edit = icon('edit', 'icon med-edit');
    row.append(iconBox, meta, edit);
    row.addEventListener('click', () => openForm(m));
    return row;
  }

  /* ================================================================ footer / backup status */
  function backupText() {
    const last = localStorage.getItem(BACKUP_KEY);
    if (!last) return { text: 'Резервну копію ще не створено.', warn: true };
    const days = Math.max(0, daysBetween(toKey(new Date(last)), todayKey()));
    return { text: `Остання резервна копія: ${fmt.relative.format(-days, 'day')}.`, warn: days > 30 };
  }

  function renderBackupStatus() {
    const box = $('backup-status');
    box.replaceChildren();
    if (!state.medicines.length) return;
    const { text, warn } = backupText();
    box.className = warn ? 'warn' : '';
    box.textContent = `${text} `;
    if (warn) {
      const save = el('button', 'link-btn', 'Зберегти копію');
      save.type = 'button';
      save.addEventListener('click', exportJSON);
      box.append(save);
    }
    $('export-hint').textContent = text;
  }

  function render() {
    renderCalendar();
    renderDoses();
    renderMedicines();
    renderBackupStatus();
  }

  /* ================================================================ add / edit dialog */
  const formDialog = $('medicine-dialog');
  const form = $('medicine-form');
  let editingId = null;

  function openForm(med = null) {
    editingId = med?.id ?? null;
    form.reset();
    clearErrors();
    $('form-title').textContent = med ? 'Редагувати ліки' : 'Додати ліки';
    $('save-medicine').textContent = med ? 'Зберегти зміни' : 'Додати';
    $('delete-medicine').hidden = !med;
    $('medicine-name').value = med?.name ?? '';
    $('medicine-dose').value = med?.dose ?? '';
    $('medicine-note').value = med?.note ?? '';
    $('medicine-time').value = med?.time ?? '09:00';
    $('medicine-start').value = med?.start ?? (selectedKey >= todayKey() ? selectedKey : todayKey());
    $('medicine-end').value = med?.end ?? '';
    const names = [...new Set(state.medicines.map(m => m.name))].sort((a, b) => a.localeCompare(b, 'uk'));
    $('medicine-names').replaceChildren(...names.map(n => Object.assign(document.createElement('option'), { value: n })));
    updateCourseHint();
    formDialog.showModal();
    if (!med) $('medicine-name').focus();
  }

  function updateCourseHint() {
    const start = $('medicine-start').value, end = $('medicine-end').value;
    let days = null;
    if (!end) $('course-hint').textContent = 'Без дати завершення — щодня, доки не зупините.';
    else if (start && end >= start) {
      days = daysBetween(start, end) + 1;
      $('course-hint').textContent = `Курс: ${plural(days, 'day')}, останній прийом — ${longDate(end)}.`;
    } else $('course-hint').textContent = '';
    form.querySelectorAll('.chip').forEach(chip => {
      const n = Number(chip.dataset.days);
      chip.setAttribute('aria-pressed', String(n === 0 ? !end : n === days));
    });
  }

  function clearErrors() {
    form.querySelectorAll('.field-error').forEach(p => { p.textContent = ''; });
    form.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
  }

  function fieldError(id, message) {
    const input = $(id);
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-errormessage', `${id}-error`);
    $(`${id}-error`).textContent = message;
    return input;
  }

  form.querySelectorAll('.chip').forEach(chip => chip.addEventListener('click', () => {
    const n = Number(chip.dataset.days);
    const start = $('medicine-start').value || todayKey();
    $('medicine-end').value = n ? addDays(start, n - 1) : '';
    updateCourseHint();
  }));
  $('medicine-start').addEventListener('change', () => {
    const pressed = form.querySelector('.chip[aria-pressed="true"]');
    const n = Number(pressed?.dataset.days);
    if (n && isValidKey($('medicine-start').value)) $('medicine-end').value = addDays($('medicine-start').value, n - 1);
    updateCourseHint();
  });
  $('medicine-end').addEventListener('change', updateCourseHint);
  $('medicine-name').addEventListener('change', () => {
    if (editingId) return;
    const existing = state.medicines.find(m => m.name.toLocaleLowerCase('uk') === $('medicine-name').value.trim().toLocaleLowerCase('uk'));
    if (existing) {
      if (!$('medicine-dose').value) $('medicine-dose').value = existing.dose;
      if (!$('medicine-note').value) $('medicine-note').value = existing.note || '';
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    clearErrors();
    const name = cleanText($('medicine-name').value);
    const time = normalizeTime($('medicine-time').value.slice(0, 5));
    const start = $('medicine-start').value;
    const end = $('medicine-end').value;
    const invalid = [];
    if (!name) invalid.push(fieldError('medicine-name', 'Вкажіть назву ліків.'));
    if (!time) invalid.push(fieldError('medicine-time', 'Вкажіть час прийому.'));
    if (!isValidKey(start)) invalid.push(fieldError('medicine-start', 'Вкажіть дату початку.'));
    if (end && !isValidKey(end)) invalid.push(fieldError('medicine-end', 'Некоректна дата.'));
    else if (end && isValidKey(start) && end < start) invalid.push(fieldError('medicine-end', 'Не раніше дати початку.'));
    if (invalid.length) { invalid[0].focus(); return; }

    const data = { name, dose: cleanText($('medicine-dose').value), note: cleanText($('medicine-note').value), time, start, end };
    const editing = editingId;
    formDialog.close();
    commit(editing ? `Зміни до «${name}» збережено` : `«${name}» додано до графіку`, () => {
      if (editing) {
        const m = state.medicines.find(item => item.id === editing);
        if (m) Object.assign(m, data);
      } else {
        state.medicines.push({ id: newId(), ...data });
      }
    });
  });

  $('delete-medicine').addEventListener('click', () => {
    const m = state.medicines.find(item => item.id === editingId);
    if (!m) return;
    formDialog.close();
    commit(`«${m.name}» видалено`, () => {
      state.medicines = state.medicines.filter(item => item.id !== m.id);
      for (const day of Object.keys(state.completed)) setTaken(day, m.id, false);
    });
  });

  /* ================================================================ export */
  function download(filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function ensureNotEmpty() {
    if (state.medicines.length) return true;
    toast('Графік порожній — поки нічого експортувати.');
    return false;
  }

  function exportJSON() {
    if (!ensureNotEmpty()) return;
    const payload = { app: APP_ID, version: EXPORT_VERSION, exportedAt: new Date().toISOString(), medicines: state.medicines, completed: state.completed };
    download(`grafik-likiv-${todayKey()}.json`, `${JSON.stringify(payload, null, 2)}\n`, 'application/json');
    try { localStorage.setItem(BACKUP_KEY, new Date().toISOString()); } catch { /* ignore */ }
    renderBackupStatus();
    toast('Резервну копію збережено. Зберігайте файл у надійному місці.');
  }

  const csvCell = value => {
    let s = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheets from treating text as a formula
    return /[;,"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const toCSV = rows => `\uFEFF${rows.map(r => r.map(csvCell).join(';')).join('\r\n')}\r\n`;

  function exportCSV() {
    if (!ensureNotEmpty()) return;
    const rows = state.medicines.slice().sort(byTime).map(m => [m.name, m.dose, m.time, m.start, m.end, m.note, m.id]);
    download(`grafik-likiv-${todayKey()}.csv`, toCSV([CSV_HEADERS, ...rows]), 'text/csv;charset=utf-8');
    toast('Таблицю збережено. Відмітки прийому зберігаються лише в резервній копії JSON.');
  }

  const CSV_EXAMPLE = [
    CSV_HEADERS.slice(0, 6),
    ['Вітамін D', '1 капсула', '09:00', '08.12.2026', '', 'після сніданку'],
    ['Омега-3', '2 капсули', '20:00', '2026-12-08', '2027-01-06', ''],
  ];

  const icsEscape = s => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const encoder = new TextEncoder();
  function icsFold(line) {
    if (encoder.encode(line).length <= 75) return line;
    const parts = [];
    let current = '', bytes = 0, limit = 75;
    for (const ch of line) {
      const size = encoder.encode(ch).length;
      if (bytes + size > limit) { parts.push(current); current = ''; bytes = 0; limit = 74; }
      current += ch;
      bytes += size;
    }
    parts.push(current);
    return parts.join('\r\n ');
  }

  function buildICS(meds) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${APP_ID}//UK`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      `X-WR-CALNAME:${icsEscape('Мій графік ліків')}`,
    ];
    if (zone) lines.push(`X-WR-TIMEZONE:${zone}`);
    for (const m of meds) {
      const description = [m.dose && `Дозування: ${m.dose}`, m.note && `Примітка: ${m.note}`, 'Створено в «Мій графік ліків»'].filter(Boolean).join('\n');
      lines.push(
        'BEGIN:VEVENT',
        `UID:${m.id.replace(/[^A-Za-z0-9._-]/g, '')}@${APP_ID}`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${m.start.replace(/-/g, '')}T${m.time.replace(':', '')}00`,
        'DURATION:PT15M',
        `RRULE:FREQ=DAILY${m.end ? `;UNTIL=${m.end.replace(/-/g, '')}T235959` : ''}`,
        `SUMMARY:${icsEscape(`💊 ${m.name}${m.dose ? ` — ${m.dose}` : ''}`)}`,
        `DESCRIPTION:${icsEscape(description)}`,
        'TRANSP:TRANSPARENT',
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(`Час прийняти: ${m.name}`)}`, 'TRIGGER:PT0M', 'END:VALARM',
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR');
    return `${lines.map(icsFold).join('\r\n')}\r\n`;
  }

  function exportICS() {
    if (!ensureNotEmpty()) return;
    const today = todayKey();
    const meds = state.medicines.filter(m => medStatus(m, today) !== 'finished');
    if (!meds.length) { toast('Усі курси вже завершено — немає подій для календаря.'); return; }
    download('grafik-likiv.ics', buildICS(meds.sort(byTime)), 'text/calendar;charset=utf-8');
    toast(`Збережено ${plural(meds.length, 'med')} як щоденні події. Відкрийте файл, щоб додати їх у календар.`);
  }

  /* ================================================================ import */
  const dataDialog = $('data-dialog');
  let pendingImport = null;

  function openData() {
    resetImport();
    renderBackupStatus();
    if (!state.medicines.length) $('export-hint').textContent = 'Додайте ліки, щоб зберегти копію або календар.';
    if (!dataDialog.open) dataDialog.showModal();
  }

  function resetImport() {
    pendingImport = null;
    $('import-start').hidden = false;
    $('import-preview').hidden = true;
    $('import-file').value = '';
    const merge = dataDialog.querySelector('input[name="import-mode"][value="merge"]');
    merge.checked = true;
  }

  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, '');
    let delimiter = null;
    const firstLine = text.match(/^[^\r\n]*/)[0];
    const hint = firstLine.match(/^sep=(.)$/i);
    if (hint) { delimiter = hint[1]; text = text.slice(firstLine.length).replace(/^\r?\n/, ''); }
    if (!delimiter) {
      const header = text.match(/^[^\r\n]*/)[0];
      const counts = [';', ',', '\t'].map(d => [d, header.split(d).length - 1]).sort((a, b) => b[1] - a[1]);
      delimiter = counts[0][1] ? counts[0][0] : ';';
    }
    const rows = [];
    let row = [], field = '', quoted = false, line = 1, rowLine = 1, fieldStart = true;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
        } else { if (c === '\n') line++; field += c; }
      } else if (c === '"' && fieldStart) { quoted = true; fieldStart = false; }
      else if (c === delimiter) { row.push(field); field = ''; fieldStart = true; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push({ cells: row, line: rowLine });
        row = []; field = ''; fieldStart = true; line++; rowLine = line;
      } else { field += c; fieldStart = false; }
    }
    if (field !== '' || row.length) { row.push(field); rows.push({ cells: row, line: rowLine }); }
    return rows.filter(r => r.cells.some(cell => cell.trim() !== ''));
  }

  function readCSV(text) {
    const rows = parseCSV(text);
    if (!rows.length) return { fatal: 'Файл порожній.' };
    const header = rows[0].cells;
    const columns = new Map();
    header.forEach((cell, index) => { const field = fieldFor(cell); if (field && !columns.has(field)) columns.set(field, index); });
    const missing = [['name', 'Назва'], ['time', 'Час'], ['start', 'Почати з']].filter(([f]) => !columns.has(f)).map(([, label]) => `«${label}»`);
    if (missing.length) {
      return { fatal: `У першому рядку не знайдено стовпців ${missing.join(', ')}. Перевірте заголовки таблиці або завантажте шаблон CSV нижче.` };
    }
    const body = rows.slice(1);
    if (!body.length) return { fatal: 'У таблиці є заголовки, але немає жодного рядка з ліками.' };
    if (body.length > LIMITS.records) return { fatal: `Забагато рядків: ${body.length}. Максимум — ${LIMITS.records}.` };
    const has = new Set([...columns.keys()].filter(f => f !== 'id'));
    const items = [], errors = [];
    for (const { cells, line } of body) {
      const raw = {};
      for (const [field, index] of columns) raw[field] = cells[index] ?? '';
      const result = normalizeRecord(raw, has, `Рядок ${line}`);
      if (result.error) errors.push(result.error); else items.push(result);
    }
    return { items, errors, completed: null, total: body.length };
  }

  function readImport(text, sourceName) {
    const trimmed = text.replace(/^\uFEFF/, '').trim();
    if (!trimmed) return { fatal: 'Файл порожній.' };
    const ext = (sourceName.match(/\.(\w+)$/)?.[1] || '').toLowerCase();
    const looksJSON = ext === 'json' || (!['csv', 'tsv'].includes(ext) && /^[[{]/.test(trimmed));
    if (looksJSON) {
      let data;
      try { data = JSON.parse(trimmed); } catch (error) {
        return { format: 'JSON', fatal: `Файл не є коректним JSON (${error.message}). Якщо це таблиця, збережіть її у форматі CSV.` };
      }
      return { format: 'JSON', ...readJSONData(data) };
    }
    return { format: 'CSV', ...readCSV(trimmed) };
  }

  async function importFile(file) {
    if (!file) return;
    if (!dataDialog.open) openData();
    if (file.size > LIMITS.fileBytes) {
      showPreview({ fatal: `Файл завеликий (${(file.size / 1048576).toFixed(1)} МБ). Максимум — 2 МБ.` }, file.name);
      return;
    }
    let text;
    try { text = await file.text(); } catch {
      showPreview({ fatal: 'Не вдалося прочитати файл.' }, file.name);
      return;
    }
    showPreview(readImport(text, file.name), file.name);
  }

  function showPreview(parsed, sourceName) {
    pendingImport = { ...parsed, sourceName };
    $('import-start').hidden = true;
    $('import-preview').hidden = false;
    renderPreview();
    $('import-preview').scrollIntoView({ block: 'nearest' });
  }

  function importMode() {
    return dataDialog.querySelector('input[name="import-mode"]:checked').value;
  }

  function renderPreview() {
    const p = pendingImport;
    if (!p) return;
    const hasCurrent = state.medicines.length > 0;
    const mode = hasCurrent ? importMode() : 'replace';
    const plan = p.fatal ? null : planImport(p, mode === 'merge' ? state.medicines : []);
    const items = plan?.rows ?? [];

    $('preview-source').textContent = `${p.sourceName}${p.format ? ` · ${p.format}` : ''}`;
    const counts = $('preview-counts');
    if (p.fatal) counts.textContent = 'Не вдалося імпортувати.';
    else {
      const parts = [`Знайдено ${plural(items.length, 'med')}`];
      if (plan.marks) parts[0] += ` і ${plural(plan.marks, 'mark')} прийому`;
      if (mode === 'merge') {
        const detail = [plan.counts.new && `нових — ${plan.counts.new}`, plan.counts.update && `оновлень — ${plan.counts.update}`, plan.counts.same && `без змін — ${plan.counts.same}`].filter(Boolean).join(', ');
        if (detail) parts.push(detail);
      } else if (hasCurrent) {
        parts.push(`поточні ${plural(state.medicines.length, 'med')} буде замінено`);
      }
      counts.textContent = `${parts.join(': ')}.`;
    }

    const errorsBox = $('preview-errors');
    const errors = p.fatal ? [p.fatal] : p.errors;
    errorsBox.hidden = !errors.length;
    errorsBox.replaceChildren();
    if (errors.length) {
      const title = el('p');
      title.append(icon('alert'), p.fatal ? 'Файл не підходить' : `Пропущено ${plural(errors.length, 'row')} з помилками`);
      const ul = el('ul');
      errors.slice(0, 8).forEach(e => ul.append(el('li', '', e)));
      if (errors.length > 8) ul.append(el('li', '', `…і ще ${errors.length - 8}`));
      errorsBox.append(title, ul);
    }

    dataDialog.querySelector('.mode-switch').hidden = !hasCurrent || !items.length;

    const list = $('preview-list');
    list.replaceChildren();
    list.hidden = !items.length;
    const tagText = { new: 'Нове', update: 'Оновлення', same: 'Без змін' };
    items.slice(0, 100).forEach(({ med, status }) => {
      const li = el('li');
      const main = el('span', 'pv-main');
      main.append(el('strong', '', med.name), el('span', '', [med.time, med.dose, med.end ? `${shortDate(med.start)} – ${shortDate(med.end)}` : `з ${shortDate(med.start)}`].filter(Boolean).join(' · ')));
      li.append(main);
      if (mode === 'merge' && hasCurrent) li.append(el('span', `pv-tag pv-${status}`, tagText[status]));
      list.append(li);
    });
    if (items.length > 100) list.append(el('li', 'more-row', `…і ще ${items.length - 100}`));

    const confirm = $('import-confirm');
    const changes = plan ? plan.counts.new + plan.counts.update + plan.newMarks : 0;
    confirm.disabled = !items.length || (mode === 'merge' && hasCurrent && !changes);
    confirm.textContent = !items.length || (hasCurrent && mode === 'merge' && changes) ? 'Імпортувати'
      : hasCurrent && mode === 'merge' ? 'Усе вже є в графіку'
        : hasCurrent ? 'Замінити графік'
          : `Імпортувати ${plural(items.length, 'med')}`;
  }

  function applyImport() {
    const p = pendingImport;
    if (!p || p.fatal) return;
    const hasCurrent = state.medicines.length > 0;
    const mode = hasCurrent ? importMode() : 'replace';
    const plan = planImport(p, mode === 'merge' ? state.medicines : []);
    if (!plan.rows.length) return;

    let message;
    if (mode === 'replace') {
      message = `Графік замінено: ${plural(plan.rows.length, 'med')}`;
    } else {
      const parts = [plan.counts.new && `+${plural(plan.counts.new, 'med')}`, plan.counts.update && `оновлено ${plan.counts.update}`, plan.newMarks && `+${plural(plan.newMarks, 'mark')}`].filter(Boolean);
      message = `Імпорт завершено: ${parts.join(', ')}`;
    }
    dataDialog.close();
    commit(message, () => {
      if (mode === 'replace') {
        state = { medicines: plan.rows.map(r => r.med), completed: plan.completed };
      } else {
        const merged = new Map(state.medicines.map(m => [m.id, m]));
        plan.rows.forEach(({ med }) => merged.set(med.id, med));
        state.medicines = [...merged.values()];
        for (const [day, ids] of Object.entries(plan.completed)) for (const id of Object.keys(ids)) setTaken(day, id, true);
      }
    });
  }

  /* ================================================================ toasts */
  const toastBox = $('toasts');
  const canPopover = typeof toastBox.showPopover === 'function';
  if (canPopover) toastBox.setAttribute('popover', 'manual');

  function raiseToasts() {
    if (!canPopover) return;
    try {
      if (toastBox.matches(':popover-open')) toastBox.hidePopover();
      if (toastBox.children.length) toastBox.showPopover();
    } catch { /* ignore */ }
  }

  function toast(message, { action, onAction, error = false } = {}) {
    const node = el('div', `toast${error ? ' error' : ''}`);
    node.append(el('span', '', message));
    let timer;
    const dismiss = () => { clearTimeout(timer); node.remove(); raiseToasts(); };
    if (action) {
      const button = el('button', '', action);
      button.type = 'button';
      button.addEventListener('click', () => { dismiss(); onAction(); });
      node.append(button);
    }
    toastBox.append(node);
    while (toastBox.children.length > 3) toastBox.firstElementChild.remove();
    raiseToasts();
    timer = setTimeout(dismiss, action ? 8000 : 4500);
  }

  /* ================================================================ wiring */
  $('open-form').addEventListener('click', () => openForm());
  $('open-data').addEventListener('click', openData);
  $('prev-month').addEventListener('click', () => shiftMonth(-1));
  $('next-month').addEventListener('click', () => shiftMonth(1));
  $('go-today').addEventListener('click', () => selectDay(todayKey()));

  $('mark-all').addEventListener('click', () => {
    const key = selectedKey;
    const pending = medsFor(key).filter(m => !isTaken(key, m.id));
    commit(`Відмічено ${plural(pending.length, 'dose')}`, () => pending.forEach(m => setTaken(key, m.id, true)));
  });

  const days = $('calendar-days');
  days.addEventListener('click', event => {
    const day = event.target.closest('.day');
    if (day) selectDay(day.dataset.key);
  });
  days.addEventListener('keydown', event => {
    const from = event.target.closest('.day')?.dataset.key ?? selectedKey;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    const weekday = (parseKey(from).getDay() + 6) % 7;
    let next = null;
    if (step) next = addDays(from, step);
    else if (event.key === 'PageUp' || event.key === 'PageDown') next = addMonths(from, event.key === 'PageUp' ? -1 : 1);
    else if (event.key === 'Home') next = addDays(from, -weekday);
    else if (event.key === 'End') next = addDays(from, 6 - weekday);
    if (!next) return;
    event.preventDefault();
    selectDay(next, { focus: true });
  });

  // Swipe between months on touch screens.
  let touch = null;
  const calendarCard = document.querySelector('.calendar-card');
  calendarCard.addEventListener('touchstart', e => { touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
  calendarCard.addEventListener('touchend', e => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
    touch = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftMonth(dx < 0 ? 1 : -1);
  }, { passive: true });

  // Dialog plumbing: [data-close] buttons and backdrop clicks.
  for (const dialog of [formDialog, dataDialog]) {
    dialog.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => dialog.close()));
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  }

  $('export-json').addEventListener('click', exportJSON);
  $('export-csv').addEventListener('click', exportCSV);
  $('export-ics').addEventListener('click', exportICS);
  $('download-template').addEventListener('click', () => download('shablon-grafiku-likiv.csv', toCSV(CSV_EXAMPLE), 'text/csv;charset=utf-8'));
  $('csv-example').textContent = CSV_EXAMPLE.map(r => r.join(';')).join('\n');
  $('json-example').textContent = JSON.stringify({
    medicines: [{ id: 'vit-d', name: 'Вітамін D', dose: '1 капсула', time: '09:00', start: '2026-12-08', end: '', note: 'після сніданку' }],
    completed: { '2026-12-08': { 'vit-d': true } },
  }, null, 2);

  $('dropzone').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', event => importFile(event.currentTarget.files?.[0]));
  $('import-text-button').addEventListener('click', () => {
    const text = $('import-text').value;
    if (!text.trim()) { $('import-text').focus(); return; }
    showPreview(readImport(text, 'Вставлений текст'), 'Вставлений текст');
  });
  $('import-cancel').addEventListener('click', resetImport);
  $('import-confirm').addEventListener('click', applyImport);
  dataDialog.querySelectorAll('input[name="import-mode"]').forEach(r => r.addEventListener('change', renderPreview));

  // Drag & drop: on the drop zone and anywhere on the page.
  const hasFiles = event => [...(event.dataTransfer?.types || [])].includes('Files');
  const dropzone = $('dropzone');
  const overlay = $('drop-overlay');
  let dragDepth = 0;
  window.addEventListener('dragenter', event => {
    if (!hasFiles(event)) return;
    dragDepth++;
    if (!formDialog.open && !dataDialog.open) overlay.hidden = false;
  });
  window.addEventListener('dragleave', event => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) { overlay.hidden = true; dropzone.classList.remove('dragging'); }
  });
  window.addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dropzone.classList.toggle('dragging', dropzone.contains(event.target));
  });
  window.addEventListener('drop', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    dropzone.classList.remove('dragging');
    if (formDialog.open) return;
    importFile(event.dataTransfer.files[0]);
  });

  // Keep in sync with other tabs, and roll over at midnight / refresh "overdue" badges.
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY) { state = loadState(); render(); }
    if (event.key === BACKUP_KEY) renderBackupStatus();
  });
  function tick() {
    const today = todayKey();
    if (today !== lastToday) {
      if (selectedKey === lastToday) { selectedKey = today; visibleMonth = monthStart(today); }
      lastToday = today;
      render();
      return;
    }
    const sig = `${selectedKey}|${medsFor(selectedKey).map(m => doseStatus(selectedKey, m)).join()}`;
    if (sig !== doseSignature) { renderDoses(); renderCalendar(); }
  }
  setInterval(tick, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

  render();
})();
