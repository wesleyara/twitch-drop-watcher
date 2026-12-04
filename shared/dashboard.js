// Painel de status compartilhado entre o popup e a página de configurações:
// canal atual, jogo, tempo assistido, próximo resgate, drops em andamento,
// últimos resgates e ações. Cada página monta o painel num elemento e ele se
// atualiza sozinho com o chrome.storage.
import { getSettings, gameMatches } from './settings.js';

export const STATUS = {
  off: { text: 'Desligado', cls: '', sub: 'Desligado' },
  starting: { text: 'Iniciando', cls: 'accent live', sub: 'Abrindo a stream…' },
  watching: { text: 'Assistindo', cls: 'ok live', sub: 'Acumulando tempo de drop' },
  fallback: { text: 'Fallback', cls: 'warn live', sub: 'Assistindo canal reserva' },
  waiting: { text: 'Aguardando', cls: '', sub: 'Todos os canais offline' },
  error: { text: 'Atenção', cls: 'err', sub: 'Precisa da sua ação' },
  done: { text: 'Concluído', cls: 'ok', sub: 'Drops do jogo concluídos' },
};

const ICON = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  game: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4"/><circle cx="16" cy="11" r="0.8" fill="currentColor"/><circle cx="18" cy="13" r="0.8" fill="currentColor"/></svg>',
  gift: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12v9H4v-9"/><path d="M2 7h20v5H2z"/><path d="M12 21V7"/><path d="M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z"/></svg>',
  window: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M10 9l5 2.5-5 2.5z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
};

const ACTIONS = {
  claimNow: { label: 'Resgatar agora', title: 'Abrir o inventário e resgatar agora', icon: ICON.gift, needsOn: true },
  checkNow: { label: 'Verificar canais', title: 'Checar agora se o canal está ao vivo', icon: ICON.refresh, needsOn: true },
  focusWindow: { label: 'Janela', title: 'Mostrar a janela da stream', icon: ICON.window, needsOn: true },
  openOptions: { label: '', title: 'Configurações', icon: ICON.gear, iconOnly: true },
};

const TOASTS = { claimNow: 'Verificando inventário…', checkNow: 'Verificando canais…' };

function template(actions) {
  const buttons = actions
    .map((a) => {
      const d = ACTIONS[a];
      return `<button class="btn${d.iconOnly ? ' btn-icon' : ''}" data-action="${a}" title="${d.title}">${d.icon}${d.label}</button>`;
    })
    .join('');
  return `
    <div class="dash-col">
      <section class="card status">
        <div class="status-head">
          <div class="avatar" data-r="avatar">?</div>
          <div class="who">
            <div class="channel" data-r="channel">—</div>
            <div class="faint small" data-r="role">canal principal</div>
            <div class="game small" data-r="gameLine" hidden>
              ${ICON.game}
              <span class="game-name" data-r="gameName"></span>
              <span class="tag" data-r="dropsTag" hidden>Drops ativados</span>
            </div>
          </div>
          <span class="pill" data-r="pill"><span class="dot"></span><span data-r="pillText">Desligado</span></span>
        </div>
        <div class="status-text muted small" data-r="statusText"></div>
        <div class="busy small" data-r="busy" hidden><span class="spinner"></span><span data-r="busyText"></span></div>
        <div class="stats">
          <div class="stat"><div class="stat-label">Assistindo há</div><div class="stat-value" data-r="watchTime">—</div></div>
          <div class="stat"><div class="stat-label">Próximo resgate</div><div class="stat-value" data-r="nextClaim">—</div></div>
        </div>
      </section>
      <div class="actions" style="--n: ${actions.filter((a) => !ACTIONS[a].iconOnly).length}">${buttons}</div>
    </div>
    <div class="dash-col">
      <section class="card list" data-r="progressCard" hidden>
        <div class="list-head"><h3>Drops em andamento</h3><span class="count-badge" data-r="progressCount"></span></div>
        <ul data-r="progressList"></ul>
      </section>
      <section class="card list">
        <div class="list-head">
          <h3>Últimos resgates</h3>
          <button class="btn btn-ghost small-btn" data-action="clearLog" title="Limpar histórico">Limpar</button>
        </div>
        <ul data-r="claimList"></ul>
        <div class="empty faint small" data-r="claimEmpty">Nenhum drop resgatado ainda.</div>
      </section>
    </div>`;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function fmtDuration(ms) {
  if (ms == null || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}h ${pad(m)}m` : `${pad(m)}:${pad(s % 60)}`;
}

function fmtWhen(ts) {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'agora';
  if (diff < 3_600_000) return `há ${Math.floor(diff / 60_000)} min`;
  if (diff < 86_400_000) return `há ${Math.floor(diff / 3_600_000)} h`;
  return new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
}

function fmtLeft(ms) {
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}min`;
}

/** Entradas antigas do histórico podem ter o nome como objeto ({ name, campaign }) em vez de texto. */
function normalizeLog(log) {
  return (log || []).map((c) => {
    const inner = c && typeof c.name === 'object' && c.name ? c.name : null;
    return { ...c, name: String((inner ? inner.name : c?.name) || 'Drop'), campaign: (inner?.campaign ?? c?.campaign) || '' };
  });
}

/**
 * Monta o painel em `root`.
 * @param {object} opts
 * @param {string[]} [opts.actions] botões, em ordem (claimNow, checkNow, focusWindow, openOptions)
 * @param {number} [opts.logLimit] quantos resgates mostrar
 * @param {(msg: string) => void} [opts.toast]
 * @param {(state, settings) => void} [opts.onChange] chamado a cada atualização
 */
export function mountDashboard(root, { actions = ['claimNow', 'focusWindow'], logLimit = 15, toast = () => {}, onChange } = {}) {
  root.classList.add('dash');
  root.innerHTML = template(actions);
  const $ = (r) => root.querySelector(`[data-r="${r}"]`);
  const send = (type) => chrome.runtime.sendMessage({ type });

  let state = null;
  let settings = null;
  let nextClaimAt = null;

  function render() {
    if (!state || !settings) return;
    const info = STATUS[state.enabled || state.status === 'done' ? state.status : 'off'] || STATUS.off;

    const channel = state.currentChannel || settings.primaryChannel || '—';
    $('channel').textContent = channel;
    $('avatar').textContent = channel[0] || '?';
    $('role').textContent = !settings.primaryChannel ? 'nenhum canal configurado' : state.enabled && state.onFallback ? 'canal de fallback' : 'canal principal';

    $('pill').className = `pill ${info.cls}`;
    $('pillText').textContent = info.text;
    $('statusText').textContent = state.enabled || ['error', 'done'].includes(state.status) ? state.statusText || '' : '';
    $('busy').hidden = !state.busy;
    $('busyText').textContent = state.busy || '';

    root.querySelectorAll('[data-action]').forEach((b) => {
      if (ACTIONS[b.dataset.action]?.needsOn) b.disabled = !state.enabled;
    });

    // jogo atual
    const showGame = state.enabled && state.currentGame && ['watching', 'fallback', 'starting'].includes(state.status);
    $('gameLine').hidden = !showGame;
    if (showGame) {
      $('gameName').textContent = state.currentGame;
      $('gameLine').classList.toggle('wrong', !gameMatches(settings.gameName, state.currentGame));
      $('gameLine').title = settings.gameName ? `Jogo do drop: ${settings.gameName}` : 'Nenhum jogo configurado';
      $('dropsTag').hidden = !state.dropsEnabled;
    }

    // drops em andamento
    const progress = state.progress || [];
    $('progressCard').hidden = progress.length === 0;
    $('progressCount').textContent = progress.length > 1 ? progress.length : '';
    const firstActive = progress.findIndex((x) => !x.ready && !x.otherGame && x.remainingMin != null);
    $('progressList').replaceChildren(
      ...progress.map((p, i) => {
        const li = el('li', `drop${i === firstActive ? ' next' : ''}${p.ready ? ' ready' : ''}${p.otherGame ? ' other' : ''}`);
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
    const log = normalizeLog(state.claimedLog);
    $('claimEmpty').hidden = log.length > 0;
    root.querySelector('[data-action="clearLog"]').hidden = log.length === 0;
    $('claimList').replaceChildren(
      ...log.slice(0, logLimit).map((c) => {
        const li = el('li', 'claim-item');
        const icon = el('div', 'claim-icon');
        icon.innerHTML = ICON.check;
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
    onChange?.(state, settings);
  }

  function tick() {
    if (!state) return;
    const watching = state.enabled && state.watchingSince && ['watching', 'fallback'].includes(state.status);
    $('watchTime').textContent = watching ? fmtDuration(Date.now() - state.watchingSince) : '—';
    $('nextClaim').textContent = state.enabled && nextClaimAt ? fmtDuration(Math.max(0, nextClaimAt - Date.now())) : '—';

    // tempo restante de cada drop: desconta o tempo assistido desde a última leitura do inventário
    const progress = state.progress || [];
    root.querySelectorAll('.drop-meta').forEach((meta) => {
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
      const etaText = watching && leftMs ? `≈ ${new Date(Date.now() + leftMs).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : watching ? '' : 'pausado';
      meta.replaceChildren(left, el('span', 'faint', etaText));
    });
  }

  async function refreshAlarm() {
    const a = await chrome.alarms.get('claim');
    nextClaimAt = a?.scheduledTime ?? null;
  }

  async function load() {
    settings = await getSettings();
    const { state: st } = await chrome.storage.local.get('state');
    state = { enabled: false, status: 'off', claimedLog: [], progress: [], ...(st || {}) };
    await refreshAlarm();
    render();
  }

  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === 'openOptions') return chrome.runtime.openOptionsPage();
    await send(action);
    if (action === 'clearLog') toast('Histórico limpo');
    else if (TOASTS[action]) toast(TOASTS[action]);
  });

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes.state) {
      state = { ...state, ...changes.state.newValue };
      await refreshAlarm();
      render();
    }
    if (area === 'sync' && changes.settings) {
      settings = await getSettings();
      render();
    }
  });

  setInterval(tick, 1000);
  load();
  return { reload: load };
}
