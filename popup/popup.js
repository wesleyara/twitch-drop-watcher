import { getSettings, normalizeChannel, applyTheme, gameMatches } from '../shared/settings.js';

const $ = (id) => document.getElementById(id);
const send = (type, extra = {}) => chrome.runtime.sendMessage({ type, ...extra });

const STATUS = {
  off: { text: 'Desligado', cls: '', sub: 'Desligado' },
  starting: { text: 'Iniciando', cls: 'accent live', sub: 'Abrindo a stream…' },
  watching: { text: 'Assistindo', cls: 'ok live', sub: 'Acumulando tempo de drop' },
  fallback: { text: 'Fallback', cls: 'warn live', sub: 'Assistindo canal reserva' },
  waiting: { text: 'Aguardando', cls: '', sub: 'Todos os canais offline' },
  error: { text: 'Atenção', cls: 'err', sub: 'Precisa da sua ação' },
};

const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

let state = null;
let settings = null;
let nextClaimAt = null;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 1800);
}

function fmtDuration(ms) {
  if (ms == null || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}h ${pad(m)}m` : `${pad(m)}:${pad(sec)}`;
}

function fmtWhen(ts) {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'agora';
  if (diff < 3_600_000) return `há ${Math.floor(diff / 60_000)} min`;
  if (diff < 86_400_000) return `há ${Math.floor(diff / 3_600_000)} h`;
  return new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render() {
  if (!state || !settings) return;
  const info = STATUS[state.enabled ? state.status : 'off'] || STATUS.off;

  $('toggle').checked = state.enabled;
  $('setup').hidden = Boolean(settings.primaryChannel);
  $('statusCard').hidden = !settings.primaryChannel;

  const channel = state.currentChannel || settings.primaryChannel || '—';
  $('channel').textContent = channel;
  $('avatar').textContent = channel[0] || '?';
  $('channelRole').textContent = state.enabled && state.onFallback ? 'canal de fallback' : 'canal principal';

  $('pill').className = `pill ${info.cls}`;
  $('pillText').textContent = info.text;
  $('subtitle').textContent = info.sub;
  $('statusText').textContent = state.enabled || state.status === 'error' ? state.statusText || '' : '';

  $('busy').hidden = !state.busy;
  $('busyText').textContent = state.busy || '';

  $('claimNow').disabled = !state.enabled;
  $('focusWindow').disabled = !state.enabled;

  // jogo atual
  const showGame = state.enabled && state.currentGame && ['watching', 'fallback', 'starting'].includes(state.status);
  $('gameLine').hidden = !showGame;
  if (showGame) {
    $('gameName').textContent = state.currentGame;
    $('gameLine').classList.toggle('wrong', !gameMatches(settings.gameName, state.currentGame));
    $('gameLine').title = settings.gameName ? `Jogo do drop: ${settings.gameName}` : 'Nenhum jogo configurado';
    $('dropsTag').hidden = !state.dropsEnabled;
  }

  // progresso
  const progress = state.progress || [];
  $('progressCard').hidden = progress.length === 0;
  $('progressList').replaceChildren(
    ...progress.map((p, i) => {
      const next = !p.ready && !p.otherGame && p.remainingMin != null && progress.findIndex((x) => !x.ready && !x.otherGame && x.remainingMin != null) === i;
      const li = el('li', `drop${next ? ' next' : ''}${p.ready ? ' ready' : ''}${p.otherGame ? ' other' : ''}`);
      const top = el('div', 'drop-top');
      const title = el('div', 'drop-title');
      title.append(el('span', 'li-name', p.name));
      const sub = [p.campaign, p.otherGame && p.gameSlug ? p.gameSlug.replace(/-/g, ' ') : ''].filter(Boolean).join(' · ');
      if (sub) title.append(el('span', 'drop-sub', sub));
      top.append(title, el('span', 'drop-pct', `${p.percent}%`));
      const bar = el('div', 'bar');
      const fill = el('span');
      fill.style.width = `${Math.min(100, Math.max(0, p.percent))}%`;
      bar.append(fill);
      const meta = el('div', 'drop-meta');
      meta.dataset.index = i;
      li.append(top, bar, meta);
      return li;
    }),
  );

  // histórico
  // entradas antigas podem ter o nome como objeto ({ name, campaign }) em vez de texto
  const log = (state.claimedLog || []).map((c) => {
    const inner = c && typeof c.name === 'object' && c.name ? c.name : null;
    return { ...c, name: String((inner ? inner.name : c?.name) || 'Drop'), campaign: (inner?.campaign ?? c?.campaign) || '' };
  });
  $('claimEmpty').hidden = log.length > 0;
  $('clearLog').hidden = log.length === 0;
  $('claimList').replaceChildren(
    ...log.slice(0, 15).map((c) => {
      const li = el('li', 'claim-item');
      const icon = el('div', 'claim-icon');
      icon.innerHTML = CHECK_SVG;
      const body = el('div', 'claim-body');
      const row = el('div', 'li-row');
      row.append(el('span', 'li-name', c.name), el('span', 'li-meta', fmtWhen(c.at)));
      body.append(row);
      const sub = [c.campaign, c.channel].filter(Boolean).join(' · ');
      if (sub) body.append(el('div', 'li-meta', sub));
      li.append(icon, body);
      return li;
    }),
  );
  tick();
}

function tick() {
  if (!state) return;
  const watching = state.enabled && state.watchingSince && ['watching', 'fallback'].includes(state.status);
  $('watchTime').textContent = watching ? fmtDuration(Date.now() - state.watchingSince) : '—';
  $('nextClaim').textContent = state.enabled && nextClaimAt ? fmtDuration(Math.max(0, nextClaimAt - Date.now())) : '—';

  // tempo restante de cada drop: desconta o tempo assistido desde a última leitura do inventário
  const progress = state.progress || [];
  document.querySelectorAll('.drop-meta').forEach((meta) => {
    const p = progress[Number(meta.dataset.index)];
    if (!p) return;
    if (p.ready) {
      meta.replaceChildren(el('span', 'ok-text', 'Pronto para resgatar'), el('span', 'faint', 'no próximo resgate'));
      return;
    }
    if (p.otherGame) {
      const left = p.remainingMin != null ? `faltam ${fmtLeft(p.remainingMin * 60_000)}` : '';
      meta.replaceChildren(el('span', 'faint', 'Outro jogo: não avança nesta live'), el('span', 'faint', left));
      return;
    }
    if (p.remainingMin == null) {
      meta.replaceChildren(el('span', null, 'Calculando quanto falta…'), el('span', 'faint', 'precisa de mais uma leitura'));
      return;
    }
    const elapsed = watching && state.progressAt ? Date.now() - Math.max(state.progressAt, state.watchingSince) : 0;
    const leftMs = Math.max(0, p.remainingMin * 60_000 - elapsed);
    const left = el('span');
    left.append(leftMs ? 'Faltam ' : 'Pronto para resgatar', ...(leftMs ? [el('b', null, fmtLeft(leftMs))] : []));
    if (p.estimated && leftMs) left.append(el('span', 'faint', ' (estimado)'));
    const eta = el('span', 'faint', watching && leftMs ? `≈ ${new Date(Date.now() + leftMs).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : watching ? '' : 'pausado');
    meta.replaceChildren(left, eta);
  });
}

function fmtLeft(ms) {
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}min`;
}

async function refreshAlarm() {
  const a = await chrome.alarms.get('claim');
  nextClaimAt = a?.scheduledTime ?? null;
}

async function load() {
  settings = await getSettings();
  applyTheme(settings.theme);
  const { state: st } = await chrome.storage.local.get('state');
  state = { enabled: false, status: 'off', claimedLog: [], progress: [], ...(st || {}) };
  await refreshAlarm();
  render();
}

/* eventos */

$('toggle').addEventListener('change', async (e) => {
  const on = e.target.checked;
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

$('claimNow').addEventListener('click', async () => {
  await send('claimNow');
  toast('Verificando inventário…');
});
$('focusWindow').addEventListener('click', () => send('focusWindow'));
$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('clearLog').addEventListener('click', async () => {
  await send('clearLog');
  toast('Histórico limpo');
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.state) {
    state = { ...state, ...changes.state.newValue };
    await refreshAlarm();
    render();
  }
  if (area === 'sync' && changes.settings) {
    settings = await getSettings();
    applyTheme(settings.theme);
    render();
  }
});

setInterval(tick, 1000);
load();
