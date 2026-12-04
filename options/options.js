import { DEFAULTS, getSettings, saveSettings, resetSettings, sanitize, normalizeChannel, applyTheme } from '../shared/settings.js';
import { mountDashboard } from '../shared/dashboard.js';

const $ = (id) => document.getElementById(id);
let settings = { ...DEFAULTS };

const STATUS = {
  off: ['Desligado', ''],
  starting: ['Iniciando', 'accent live'],
  watching: ['Assistindo', 'ok live'],
  fallback: ['Fallback', 'warn live'],
  waiting: ['Aguardando', ''],
  error: ['Atenção', 'err'],
  done: ['Concluído', 'ok'],
};

const GRIP = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';
const X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';

/* ---------- utilidades ---------- */

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 1600);
}

let saveTimer;
function save(patch, { quiet = false, delay = 250 } = {}) {
  Object.assign(settings, patch);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    settings = await saveSettings(settings);
    if (!quiet) toast('Salvo');
  }, delay);
}

function fmtMinutes(v) {
  const n = Number(v);
  if (n < 1) return `${Math.round(n * 60)} s`;
  return Number.isInteger(n) ? `${n} min` : `${n.toString().replace('.', ',')} min`;
}

/* ---------- render ---------- */

function renderRanges() {
  document.querySelectorAll('input[type="range"][data-key]').forEach((r) => {
    r.value = settings[r.dataset.key];
    paintRange(r);
  });
}

function paintRange(r) {
  const pct = ((r.value - r.min) / (r.max - r.min)) * 100;
  r.style.setProperty('--fill', `${pct}%`);
  const out = document.querySelector(`output[data-for="${r.id}"]`);
  if (out) out.textContent = out.dataset.unit === 'x' ? `${r.value}×` : fmtMinutes(r.value);
}

function renderSegmented() {
  document.querySelectorAll('.segmented[data-key]').forEach((seg) => {
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === String(settings[seg.dataset.key])));
  });
  $('minimizedWarn').hidden = settings.windowState !== 'minimized';
}

function renderToggles() {
  document.querySelectorAll('input[type="checkbox"][data-key]').forEach((c) => {
    c.checked = Boolean(settings[c.dataset.key]);
  });
}

function renderFallback() {
  const list = $('fallbackList');
  const items = settings.fallbackChannels;
  $('fallbackCount').textContent = items.length;
  $('fallbackEmpty').hidden = items.length > 0;
  list.replaceChildren(
    ...items.map((ch, i) => {
      const li = document.createElement('li');
      li.className = 'chip';
      li.draggable = true;
      li.dataset.index = i;
      li.innerHTML = `<span class="grip">${GRIP}</span><span class="rank"></span><span class="avatar"></span><span class="name"></span><button type="button" class="btn btn-ghost btn-icon" title="Remover">${X}</button>`;
      li.querySelector('.rank').textContent = i + 1;
      li.querySelector('.avatar').textContent = ch[0];
      li.querySelector('.name').textContent = ch;
      li.querySelector('button').addEventListener('click', () => {
        save({ fallbackChannels: settings.fallbackChannels.filter((_, j) => j !== i) });
        renderFallback();
      });
      return li;
    }),
  );
}

function renderAll() {
  applyTheme(settings.theme);
  const primary = $('primaryChannel');
  if (document.activeElement !== primary) primary.value = settings.primaryChannel;
  const game = $('gameName');
  if (document.activeElement !== game) game.value = settings.gameName;
  renderRanges();
  renderSegmented();
  renderToggles();
  renderFallback();
}

function renderStatus(state) {
  const st = state || {};
  const [text, cls] = STATUS[st.enabled || st.status === 'done' ? st.status : 'off'] || STATUS.off;
  $('pill').className = `pill ${cls}`;
  $('pillText').textContent = text;
  $('toggle').checked = Boolean(st.enabled);
}

/* ---------- eventos ---------- */

// canal principal
$('primaryChannel').addEventListener('input', (e) => {
  const wrap = e.target.closest('.input-prefix');
  const raw = e.target.value.trim();
  const ch = normalizeChannel(raw);
  wrap.classList.toggle('invalid', Boolean(raw) && !ch);
  if (ch || !raw) save({ primaryChannel: ch }, { delay: 700 });
});
$('primaryChannel').addEventListener('blur', (e) => {
  const ch = normalizeChannel(e.target.value);
  if (ch) e.target.value = ch;
});

// jogo do drop
$('gameName').addEventListener('input', (e) => save({ gameName: e.target.value.trim() }, { delay: 800 }));

// fallback
$('fallbackForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('fallbackInput');
  const ch = normalizeChannel(input.value);
  if (!ch) {
    input.classList.add('invalid');
    return toast('Nome de canal inválido');
  }
  if (ch === settings.primaryChannel) return toast('Esse já é o canal principal');
  if (settings.fallbackChannels.includes(ch)) return toast('Canal já está na lista');
  input.value = '';
  input.classList.remove('invalid');
  save({ fallbackChannels: [...settings.fallbackChannels, ch] });
  renderFallback();
});
$('fallbackInput').addEventListener('input', (e) => e.target.classList.remove('invalid'));

// arrastar e soltar
let dragIndex = null;
const list = $('fallbackList');
list.addEventListener('dragstart', (e) => {
  const li = e.target.closest('.chip');
  if (!li) return;
  dragIndex = Number(li.dataset.index);
  li.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
});
list.addEventListener('dragend', () => {
  dragIndex = null;
  list.querySelectorAll('.chip').forEach((c) => c.classList.remove('dragging', 'drop-before', 'drop-after'));
});
list.addEventListener('dragover', (e) => {
  e.preventDefault();
  const li = e.target.closest('.chip');
  list.querySelectorAll('.chip').forEach((c) => c.classList.remove('drop-before', 'drop-after'));
  if (!li) return;
  const rect = li.getBoundingClientRect();
  li.classList.add(e.clientY < rect.top + rect.height / 2 ? 'drop-before' : 'drop-after');
});
list.addEventListener('drop', (e) => {
  e.preventDefault();
  const li = e.target.closest('.chip');
  if (!li || dragIndex == null) return;
  const rect = li.getBoundingClientRect();
  let to = Number(li.dataset.index) + (e.clientY < rect.top + rect.height / 2 ? 0 : 1);
  const arr = [...settings.fallbackChannels];
  const [moved] = arr.splice(dragIndex, 1);
  if (to > dragIndex) to -= 1;
  arr.splice(to, 0, moved);
  save({ fallbackChannels: arr });
  renderFallback();
});

// sliders
document.querySelectorAll('input[type="range"][data-key]').forEach((r) => {
  r.addEventListener('input', () => {
    paintRange(r);
    save({ [r.dataset.key]: Number(r.value) }, { delay: 500 });
  });
});

// segmentados
document.querySelectorAll('.segmented[data-key]').forEach((seg) => {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    save({ [seg.dataset.key]: b.dataset.value });
    renderSegmented();
    if (seg.dataset.key === 'theme') applyTheme(b.dataset.value);
  });
});

// toggles
document.querySelectorAll('input[type="checkbox"][data-key]').forEach((c) => {
  c.addEventListener('change', () => save({ [c.dataset.key]: c.checked }));
});

// liga/desliga
$('toggle').addEventListener('change', async (e) => {
  if (e.target.checked && !settings.primaryChannel) {
    e.target.checked = false;
    $('primaryChannel').focus();
    return toast('Defina o canal principal primeiro');
  }
  await chrome.runtime.sendMessage({ type: e.target.checked ? 'start' : 'stop' });
});

// backup
$('exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'drop-watcher-config.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('importFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    settings = await saveSettings(sanitize(data));
    renderAll();
    toast('Configurações importadas');
  } catch {
    toast('Arquivo inválido');
  }
  e.target.value = '';
});
$('resetBtn').addEventListener('click', async () => {
  if (!confirm('Restaurar todas as configurações para o padrão? Seus canais serão apagados.')) return;
  settings = await resetSettings();
  renderAll();
  toast('Padrões restaurados');
});

// navegação ativa conforme a rolagem
const links = [...document.querySelectorAll('#nav a')];
const observer = new IntersectionObserver(
  (entries) => {
    for (const en of entries) {
      if (en.isIntersecting) links.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${en.target.id}`));
    }
  },
  { rootMargin: '-30% 0px -60% 0px' },
);
document.querySelectorAll('.section').forEach((s) => observer.observe(s));

// sincroniza com mudanças externas (popup, outra janela)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.settings) {
    settings = sanitize(changes.settings.newValue);
    renderAll();
  }
  if (area === 'local' && changes.state) renderStatus(changes.state.newValue);
});

/* ---------- init ---------- */
mountDashboard($('dashboard'), { actions: ['claimNow', 'checkNow', 'focusWindow'], logLimit: 30, toast });

(async () => {
  settings = await getSettings();
  renderAll();
  const { state } = await chrome.storage.local.get('state');
  renderStatus(state);
})();
