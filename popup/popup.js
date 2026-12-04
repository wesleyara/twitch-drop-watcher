import { getSettings, normalizeChannel, applyTheme } from '../shared/settings.js';
import { mountDashboard, STATUS } from '../shared/dashboard.js';

const $ = (id) => document.getElementById(id);
const send = (type, extra = {}) => chrome.runtime.sendMessage({ type, ...extra });

let settings = null;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 1800);
}

mountDashboard($('dashboard'), {
  actions: ['claimNow', 'focusWindow', 'openOptions'],
  toast,
  onChange(state, s) {
    settings = s;
    applyTheme(s.theme);
    const info = STATUS[state.enabled || state.status === 'done' ? state.status : 'off'] || STATUS.off;
    $('toggle').checked = state.enabled;
    $('subtitle').textContent = info.sub;
    $('setup').hidden = Boolean(s.primaryChannel);
  },
});

$('toggle').addEventListener('change', async (e) => {
  const on = e.target.checked;
  settings ??= await getSettings();
  if (on && !settings.primaryChannel) {
    e.target.checked = false;
    $('setupChannel').focus();
    toast('Defina um canal primeiro');
    return;
  }
  e.target.disabled = true;
  try {
    await send(on ? 'start' : 'stop');
    toast(on ? 'Ligado — abrindo a stream' : 'Desligado');
  } finally {
    e.target.disabled = false;
  }
});

$('setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('setupChannel');
  const channel = normalizeChannel(input.value);
  if (!channel) {
    input.classList.add('invalid');
    toast('Nome de canal inválido');
    return;
  }
  input.classList.remove('invalid');
  await send('setPrimary', { channel });
  toast(`Canal ${channel} salvo`);
});
$('setupChannel').addEventListener('input', (e) => e.target.classList.remove('invalid'));
