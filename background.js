// Service worker: mantém a stream tocando numa janela dedicada, troca de canal quando
// fica offline e resgata drops no inventário periodicamente.
import { getSettings, saveSettings, normalizeChannel, gameMatches, WINDOW_SIZES } from './shared/settings.js';

const TWITCH = 'https://www.twitch.tv';
const INVENTORY_URL = `${TWITCH}/drops/inventory`;
const PROBE_TIMEOUT_MS = 45_000;
const INVENTORY_TIMEOUT_MS = 60_000;
const MAX_LOG = 30;
const ICON = 'icons/icon128.png';

const ALARM = { live: 'liveCheck', claim: 'claim', primary: 'primaryCheck', claimEta: 'claimEta' };

const STATE_DEFAULT = {
  enabled: false,
  windowId: null,
  streamTabId: null,
  currentChannel: null,
  onFallback: false,
  status: 'off', // off | starting | watching | fallback | waiting | error | done
  statusText: '',
  watchingSince: null,
  offlineStrikes: 0,
  lastSearchAt: 0,
  lastClaimAt: null,
  claimedLog: [],
  progress: [],
  progressAt: null,
  progressHistory: {},
  nearNotified: {},
  currentGame: null,
  dropsEnabled: false,
  offlineNotified: false,
  sawGameDrops: false, // já apareceu drop do jogo no inventário nesta sessão
  startedAt: null, // quando foi ligada (para o tempo mínimo antes de considerar "acabou")
  doneStrikes: 0, // leituras seguidas sem nenhum drop do jogo pendente
  busy: '',
};

/* ---------------- estado ---------------- */

async function getState() {
  const { state } = await chrome.storage.local.get('state');
  return { ...STATE_DEFAULT, ...(state || {}) };
}

async function setState(patch) {
  const next = { ...(await getState()), ...patch };
  await chrome.storage.local.set({ state: next });
  updateBadge(next);
  return next;
}

const BADGE = {
  watching: ['', '#22c55e'],
  fallback: ['FB', '#f59e0b'],
  waiting: ['…', '#64748b'],
  starting: ['…', '#8b5cf6'],
  error: ['!', '#ef4444'],
  off: ['', '#000000'],
};

async function updateBadge(state) {
  const [text, color] = BADGE[state.status] || BADGE.off;
  let shown = state.status === 'watching' ? 'ON' : text;
  if (state.enabled && ['watching', 'fallback'].includes(state.status) && state.progress?.length) {
    const s = await getSettings();
    // maior % entre os drops que avançam nesta live; se nenhum avança, entre todos
    const active = state.progress.filter((p) => !p.ready && !p.otherGame);
    const pool = active.length ? active : state.progress;
    if (s.badgeProgress) shown = `${Math.max(...pool.map((p) => p.percent))}%`;
  }
  chrome.action.setBadgeText({ text: state.enabled ? shown : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
}

/* -------- papéis de abas gerenciadas (sobrevivem ao restart do SW) -------- */

async function getRoles() {
  const { roles } = await chrome.storage.session.get('roles');
  return roles || {};
}
async function setRole(tabId, role, extra = {}) {
  const roles = await getRoles();
  roles[tabId] = { role, ...extra };
  await chrome.storage.session.set({ roles });
}
async function clearRole(tabId) {
  const roles = await getRoles();
  delete roles[tabId];
  await chrome.storage.session.set({ roles });
}

/* -------- fila exclusiva: uma operação longa por vez -------- */

let queue = Promise.resolve();
function exclusive(fn) {
  const run = queue.then(() => fn());
  queue = run.catch((e) => console.error('[DropWatcher]', e));
  return run;
}

/* -------- espera de resultado vindo de content script -------- */

const waiters = new Map();
function waitForTab(tabId, type, ms) {
  return new Promise((resolve) => {
    const key = `${tabId}:${type}`;
    const timer = setTimeout(() => {
      waiters.delete(key);
      resolve(null);
    }, ms);
    waiters.set(key, (data) => {
      clearTimeout(timer);
      waiters.delete(key);
      resolve(data);
    });
  });
}
function resolveWaiter(tabId, type, data) {
  const fn = waiters.get(`${tabId}:${type}`);
  if (fn) fn(data);
}

/* ---------------- utilidades ---------------- */

const channelUrl = (c) => `${TWITCH}/${c}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function channelFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'www.twitch.tv') return '';
    return normalizeChannel(u.pathname.split('/')[1] || '');
  } catch {
    return '';
  }
}

async function notify(kind, title, message) {
  const s = await getSettings();
  const enabled = { claim: s.notifyClaim, done: s.notifyClaim, switch: s.notifySwitch, offline: s.notifyAllOffline, error: s.notifyErrors, near: s.notifyNearEnd }[kind];
  if (!enabled) return;
  chrome.notifications.create(`dw-${kind}-${Date.now()}`, {
    type: 'basic',
    iconUrl: ICON,
    title,
    message,
    priority: kind === 'claim' ? 2 : 0,
  });
}

async function tabExists(tabId) {
  if (tabId == null) return false;
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

async function windowExists(windowId) {
  if (windowId == null) return false;
  try {
    await chrome.windows.get(windowId);
    return true;
  } catch {
    return false;
  }
}

/** Cria uma aba já registrada com um papel antes de carregar a Twitch (evita corrida com o content script). */
async function createManagedTab(windowId, url, role, extra) {
  const s = await getSettings();
  const tab = await chrome.tabs.create({ windowId, url: 'about:blank', active: false });
  await setRole(tab.id, role, extra);
  await chrome.tabs.update(tab.id, { url, muted: s.muted });
  return tab;
}

async function closeTab(tabId) {
  await clearRole(tabId);
  await chrome.tabs.remove(tabId).catch(() => {});
}

/* ---------------- janela dedicada ---------------- */

async function ensureWindow() {
  const st = await getState();
  if ((await windowExists(st.windowId)) && (await tabExists(st.streamTabId))) return st;

  const s = await getSettings();
  const channel = st.currentChannel || s.primaryChannel;
  const { width, height } = WINDOW_SIZES[s.windowSize];

  let windowId = st.windowId;
  let tabId;
  if (await windowExists(windowId)) {
    // janela existe mas a aba da stream sumiu
    const tab = await chrome.tabs.create({ windowId, url: 'about:blank', active: true });
    tabId = tab.id;
  } else {
    const win = await chrome.windows.create({ url: 'about:blank', focused: false, width, height, type: 'normal' });
    windowId = win.id;
    tabId = win.tabs[0].id;
    if (s.windowState === 'minimized') await chrome.windows.update(windowId, { state: 'minimized' });
  }
  await setRole(tabId, 'stream');
  await chrome.tabs.update(tabId, { url: channelUrl(channel), muted: s.muted, autoDiscardable: false });

  return setState({
    windowId,
    streamTabId: tabId,
    currentChannel: channel,
    onFallback: channel !== s.primaryChannel,
    watchingSince: Date.now(),
    offlineStrikes: 0,
  });
}

async function navigateStream(channel, { isFallback, reason } = {}) {
  const st = await ensureWindow();
  const s = await getSettings();
  await chrome.tabs.update(st.streamTabId, { url: channelUrl(channel), muted: s.muted });
  const fallback = isFallback ?? channel !== s.primaryChannel;
  await setState({
    currentChannel: channel,
    onFallback: fallback,
    status: fallback ? 'fallback' : 'watching',
    statusText: reason || '',
    watchingSince: Date.now(),
    offlineStrikes: 0,
    offlineNotified: false,
  });
}

/* ---------------- alarms ---------------- */

async function scheduleAlarms() {
  const s = await getSettings();
  await chrome.alarms.clearAll();
  chrome.alarms.create(ALARM.live, { delayInMinutes: Math.max(0.5, s.liveCheckIntervalMin), periodInMinutes: s.liveCheckIntervalMin });
  chrome.alarms.create(ALARM.claim, { delayInMinutes: 1, periodInMinutes: s.claimIntervalMin });
  chrome.alarms.create(ALARM.primary, { delayInMinutes: s.primaryCheckIntervalMin, periodInMinutes: s.primaryCheckIntervalMin });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const st = await getState();
  if (!st.enabled) return;
  if (alarm.name === ALARM.live) exclusive(liveCheck);
  else if (alarm.name === ALARM.claim || alarm.name === ALARM.claimEta) exclusive(runClaim);
  else if (alarm.name === ALARM.primary) exclusive(primaryCheck);
});

/* ---------------- liga / desliga ---------------- */

async function start() {
  const s = await getSettings();
  if (!s.primaryChannel) {
    await setState({ enabled: false, status: 'error', statusText: 'Defina um canal principal nas configurações.' });
    chrome.runtime.openOptionsPage();
    return;
  }
  const prev = await getState();
  if (prev.enabled && (await windowExists(prev.windowId))) {
    await scheduleAlarms();
    return;
  }
  await setState({ ...STATE_DEFAULT, enabled: true, status: 'starting', statusText: 'Abrindo a stream…', startedAt: Date.now(), claimedLog: (await getState()).claimedLog, progressHistory: (await getState()).progressHistory, currentChannel: s.primaryChannel });
  await ensureWindow();
  await scheduleAlarms();
}

async function stop() {
  const st = await getState();
  await setState({ enabled: false, status: 'off', statusText: '', busy: '' });
  await chrome.alarms.clearAll();
  if (await windowExists(st.windowId)) await chrome.windows.remove(st.windowId).catch(() => {});
  await chrome.storage.session.set({ roles: {} });
  await setState({ windowId: null, streamTabId: null, currentChannel: null, watchingSince: null });
}

/* ---------------- checagem de "ao vivo" ---------------- */

async function getStreamStatus(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'getStatus' });
  } catch {
    return null;
  }
}

async function liveCheck() {
  let st = await getState();
  if (!st.enabled) return;
  st = await ensureWindow();
  const s = await getSettings();

  // A Twitch pode ter redirecionado (raid/host): volta ao canal esperado ou troca.
  const tab = await chrome.tabs.get(st.streamTabId);
  const onChannel = channelFromUrl(tab.url || tab.pendingUrl || '');
  if (onChannel && onChannel !== st.currentChannel) {
    await setState({ statusText: `Redirecionado para ${onChannel} (provável raid).` });
    return findAndSwitch({ exclude: st.currentChannel, reason: `${st.currentChannel} encerrou a live` });
  }

  if (st.status === 'waiting') return findAndSwitch({}); // sondagem por HTML é barata

  const status = await getStreamStatus(st.streamTabId);
  if (!status) {
    const strikes = st.offlineStrikes + 1;
    await setState({ offlineStrikes: strikes });
    if (strikes >= 3) {
      await chrome.tabs.reload(st.streamTabId).catch(() => {});
      await setState({ offlineStrikes: 0, statusText: 'Página recarregada' });
    }
    return;
  }

  const ev = evaluate(s, status);
  const info = { currentGame: status.game || null, dropsEnabled: Boolean(status.dropsEnabled) };
  if (ev.ok) {
    const want = st.onFallback ? 'fallback' : 'watching';
    if (st.status !== want || st.offlineStrikes || st.currentGame !== info.currentGame) {
      await setState({ ...info, status: want, offlineStrikes: 0, statusText: '' });
    }
    return;
  }

  const strikes = st.offlineStrikes + 1;
  const what = describe(st.currentChannel, status, ev);
  await setState({ ...info, offlineStrikes: strikes, statusText: `${what} (${strikes}/${s.offlineStrikes})` });
  if (strikes >= s.offlineStrikes) await findAndSwitch({ exclude: st.currentChannel, reason: what });
}

/**
 * Decide se a live serve para o drop: precisa estar ao vivo e, se houver jogo configurado,
 * na categoria certa. `strictGame` = categoria desconhecida conta como inválida (usado nas sondagens).
 */
function evaluate(s, status, { strictGame = false } = {}) {
  if (!status?.live) return { ok: false, why: 'offline' };
  if (!s.gameName) return { ok: true };
  if (!status.game && !status.slug) return strictGame ? { ok: false, why: 'unknownGame' } : { ok: true, unknownGame: true };
  if (gameMatches(s.gameName, status.game, status.slug)) return { ok: true };
  return { ok: false, why: 'wrongGame' };
}

const describe = (channel, status, ev) =>
  ev.why === 'wrongGame' ? `${channel} está em ${status.game || 'outro jogo'}` : `${channel} está offline`;

function decodeHtml(v) {
  return v
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/**
 * Lê o cabeçalho HTML do canal (sem abrir aba). A Twitch entrega:
 *   og:title    "Canal - Ao vivo na Twitch" (ao vivo) | "Canal - Twitch" (offline)
 *   description "título da live | Transmitindo <jogo>."
 */
async function fetchChannelMeta(channel) {
  try {
    const res = await fetch(channelUrl(channel), { credentials: 'include', cache: 'no-store' });
    if (!res.ok) return null;
    const html = await res.text();
    const metas = {};
    for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
      const key = tag.match(/\b(?:property|name)="([^"]+)"/i)?.[1];
      const content = tag.match(/\bcontent="([^"]*)"/i)?.[1];
      if (key && content != null) metas[key.toLowerCase()] = decodeHtml(content);
    }
    const title = metas['og:title'];
    if (!title || !/twitch\s*$/i.test(title)) return null;
    const suffix = title.split(' - ').pop().trim().toLowerCase();
    const live = suffix !== 'twitch';
    let game = null;
    const desc = metas.description || metas['og:description'] || '';
    if (live && desc.includes('|')) {
      game = desc.split('|').pop().trim()
        .replace(/^(transmitindo|streaming|transmitiendo|en train de streamer|streamt)\s+/i, '')
        .replace(/\.$/, '').trim() || null;
    }
    return { live, game, slug: null, source: 'meta' };
  } catch {
    return null;
  }
}

/** Verifica se o canal está ao vivo no jogo certo: primeiro pelo HTML, e só abre aba se não der para saber. */
async function probeChannel(channel) {
  const s = await getSettings();
  await setState({ busy: `Verificando ${channel}…` });
  const meta = await fetchChannelMeta(channel);
  if (meta && (!meta.live || !s.gameName || meta.game)) {
    await setState({ busy: '' });
    return evaluate(s, meta, { strictGame: true }).ok;
  }
  return probeChannelInTab(channel);
}

/** Abre o canal numa aba temporária e devolve se está ao vivo no jogo certo. */
async function probeChannelInTab(channel) {
  const st = await ensureWindow();
  await setState({ busy: `Verificando ${channel}…` });
  const tab = await createManagedTab(st.windowId, channelUrl(channel), 'probe', { channel });
  const result = await waitForTab(tab.id, 'probeResult', PROBE_TIMEOUT_MS);
  await closeTab(tab.id);
  await setState({ busy: '' });
  return evaluate(await getSettings(), result, { strictGame: true }).ok;
}

async function findAndSwitch({ exclude, reason }) {
  const s = await getSettings();
  const st = await getState();
  const candidates = [s.primaryChannel, ...s.fallbackChannels].filter((c) => c && c !== exclude);
  await setState({ lastSearchAt: Date.now() });

  for (const channel of candidates) {
    if (!(await getState()).enabled) return;
    if (await probeChannel(channel)) {
      const isFallback = channel !== s.primaryChannel;
      await navigateStream(channel, { isFallback, reason });
      await notify('switch', isFallback ? 'Trocando para o fallback' : 'De volta ao canal principal', `${reason ? reason + '. ' : ''}Assistindo agora: ${channel}`);
      return;
    }
  }

  // ninguém ao vivo: estaciona no principal e espera
  const stTab = await ensureWindow();
  const parked = await chrome.tabs.get(stTab.streamTabId).catch(() => null);
  if (channelFromUrl(parked?.url || parked?.pendingUrl || '') !== s.primaryChannel) {
    await chrome.tabs.update(stTab.streamTabId, { url: channelUrl(s.primaryChannel) });
  }
  await setState({
    status: 'waiting',
    currentChannel: s.primaryChannel,
    onFallback: false,
    statusText: s.gameName
      ? `Nenhum canal da lista está ao vivo em ${s.gameName}. Tentando de novo em breve.`
      : 'Nenhum canal da lista está ao vivo. Tentando de novo em breve.',
    watchingSince: null,
    offlineStrikes: 0,
  });
  if (!st.offlineNotified) {
    await notify('offline', s.gameName ? `Ninguém ao vivo em ${s.gameName}` : 'Todos os canais offline', 'Vou continuar verificando e volto a assistir assim que alguém entrar ao vivo.');
    await setState({ offlineNotified: true });
  }
}

async function primaryCheck() {
  const st = await getState();
  if (!st.enabled) return;
  const s = await getSettings();
  if (st.status === 'waiting') return findAndSwitch({});
  if (!st.onFallback || st.currentChannel === s.primaryChannel) return;
  if (await probeChannel(s.primaryChannel)) {
    await navigateStream(s.primaryChannel, { isFallback: false, reason: `${s.primaryChannel} voltou ao vivo` });
    await notify('switch', 'De volta ao canal principal', `${s.primaryChannel} voltou ao vivo.`);
  }
}

/* ---------------- resgate no inventário ---------------- */

async function runClaim() {
  const st = await ensureWindow();
  await setState({ busy: 'Verificando inventário…' });
  const tab = await createManagedTab(st.windowId, INVENTORY_URL, 'inventory');
  const result = await waitForTab(tab.id, 'inventoryResult', INVENTORY_TIMEOUT_MS);
  await closeTab(tab.id);

  const now = Date.now();
  if (!result) {
    await setState({ busy: '', lastClaimAt: now, statusText: 'Inventário não respondeu a tempo.' });
    return;
  }
  if (!result.loggedIn) {
    const wasError = (await getState()).status === 'error';
    await setState({ busy: '', lastClaimAt: now, status: 'error', statusText: 'Você não está logado na Twitch.' });
    if (!wasError) await notify('error', 'Login necessário', 'Entre na sua conta da Twitch para que os drops possam ser resgatados.');
    return;
  }

  const fresh = await getState();
  const claimed = (result.claimed || []).map(claimEntry);
  const claimedLog = [
    ...claimed.map((c) => ({ name: c.name, campaign: c.campaign || '', at: now, channel: fresh.currentChannel })),
    ...fresh.claimedLog.map((c) => ({ ...c, ...claimEntry(c) })),
  ].slice(0, MAX_LOG);
  const s = await getSettings();
  const refGame = s.gameName || fresh.currentGame || '';
  const { progress, progressHistory } = enrichProgress(result.progress || [], fresh.progressHistory, now, fresh.watchingSince, refGame);
  const patch = { busy: '', lastClaimAt: now, progress, progressHistory, progressAt: now, claimedLog };
  if (fresh.status === 'error') Object.assign(patch, { status: fresh.onFallback ? 'fallback' : 'watching', statusText: '' });
  await setState(patch);
  await afterProgress(progress, now);
  const finished = await checkGameDone(progress, refGame);

  if (finished) return;
  if (claimed.length) {
    await notify('claim', claimed.length > 1 ? `${claimed.length} drops resgatados!` : 'Drop resgatado!', claimed.map(dropLabel).join('\n'));
  }
}

/* ---------------- progresso dos drops ---------------- */

/** Normaliza um item resgatado: aceita string (formato antigo) ou objeto, inclusive com `name` aninhado. */
function claimEntry(c) {
  let item = c;
  while (item && typeof item === 'object' && item.name && typeof item.name === 'object') item = { ...item.name, ...item, name: item.name.name, campaign: item.campaign || item.name.campaign };
  if (typeof item === 'string') return { name: item, campaign: '' };
  return { ...item, name: typeof item?.name === 'string' && item.name ? item.name : 'Drop', campaign: typeof item?.campaign === 'string' ? item.campaign : '' };
}

const dropKey = (p) => p.key || `${p.campaign || ''}|${p.name}`;
const dropLabel = (p) => (p.campaign ? `${p.name} (${p.campaign})` : p.name);

/**
 * Calcula minutos restantes e horário previsto de cada drop do inventário.
 * Vários drops (de campanhas e jogos diferentes) podem avançar ao mesmo tempo; cada um
 * é identificado por campanha + nome. Usa a duração total lida no card; sem ela, estima
 * pela velocidade de avanço do % entre leituras. Drops de outro jogo que não o da live
 * atual são marcados `otherGame`: aparecem, mas não avançam aqui e não contam para ETA.
 */
function enrichProgress(items, prevHistory = {}, now, watchingSince, refGame = '') {
  const progressHistory = {};
  const out = items.map((p) => {
    const key = dropKey(p);
    const otherGame = Boolean(refGame && p.gameSlug && !gameMatches(refGame, '', p.gameSlug));
    // em 100%: "Pronto para resgatar" até sumir do inventário
    if (p.percent >= 100) return { ...p, key, otherGame, ready: true, remainingMin: 0, estimated: false, eta: null };

    const prev = prevHistory[key];
    // reinicia a amostra se o % voltou ou se a sessão de assistir recomeçou (troca de canal, pausa)
    const valid = prev && p.percent >= prev.p0 && (!watchingSince || prev.t0 >= watchingSince);
    const h = valid ? prev : { p0: p.percent, t0: now };
    progressHistory[key] = h;

    let remainingMin = null;
    let estimated = false;
    if (p.totalMin) {
      remainingMin = (p.totalMin * (100 - p.percent)) / 100;
    } else if (p.percent > h.p0 && now > h.t0) {
      const ratePerMin = (p.percent - h.p0) / ((now - h.t0) / 60_000);
      remainingMin = (100 - p.percent) / ratePerMin;
      estimated = true;
    }
    return {
      ...p,
      key,
      otherGame,
      remainingMin: remainingMin == null ? null : Math.max(0, Math.round(remainingMin)),
      estimated,
      eta: remainingMin == null || otherGame ? null : now + remainingMin * 60_000,
    };
  });
  // ordem: prontos, depois os que avançam (menos tempo primeiro), depois os de outro jogo
  const rank = (p) => (p.ready ? 0 : p.otherGame ? 2 : 1);
  out.sort((a, b) => rank(a) - rank(b) || (a.remainingMin ?? Infinity) - (b.remainingMin ?? Infinity) || b.percent - a.percent);
  return { progress: out, progressHistory };
}

/**
 * Fecha a stream quando não sobra nenhum drop do jogo no inventário (nem em andamento,
 * nem pronto para resgatar). Só conta depois de ter visto drops do jogo nesta sessão ou
 * de assistir por DONE_MIN_WATCH_MS (evita desligar logo ao ligar, antes de a Twitch
 * registrar o progresso) e exige duas leituras vazias seguidas (evita falha de carregamento).
 * @returns {Promise<boolean>} true se desligou
 */
// sem ter visto drops do jogo, espera esse tempo assistindo antes de concluir que não há nada:
// é o tempo para a Twitch registrar o progresso de uma campanha que acabou de começar
const DONE_MIN_WATCH_MS = 15 * 60_000;

async function checkGameDone(progress, refGame) {
  const s = await getSettings();
  if (!s.stopWhenDone || !refGame) return false;
  let st = await getState();
  if (!st.startedAt) {
    await setState({ startedAt: Date.now() });
    st = await getState();
  }
  const pending = progress.filter((p) => (p.gameSlug ? gameMatches(refGame, '', p.gameSlug) : !p.otherGame));
  if (pending.length) {
    if (!st.sawGameDrops || st.doneStrikes) await setState({ sawGameDrops: true, doneStrikes: 0 });
    return false;
  }
  if (!st.sawGameDrops && Date.now() - st.startedAt < DONE_MIN_WATCH_MS) return false;
  const doneStrikes = (st.doneStrikes || 0) + 1;
  if (doneStrikes < 2) {
    await setState({ doneStrikes });
    // confirma logo, sem esperar o intervalo normal de resgate
    chrome.alarms.create(ALARM.claimEta, { delayInMinutes: 1 });
    return false;
  }
  await stop();
  const text = `Não há mais drops de ${refGame} para assistir ou resgatar. A stream foi fechada.`;
  await setState({ status: 'done', statusText: text, sawGameDrops: false, doneStrikes: 0 });
  await notify('done', 'Drops concluídos!', text);
  return true;
}

async function afterProgress(progress, now) {
  const s = await getSettings();
  const st = await getState();

  // aviso de "quase pronto", uma vez por drop (só dos que avançam nesta live)
  const nearNotified = {};
  const near = [];
  for (const p of progress) {
    const already = st.nearNotified?.[p.key];
    if (already) nearNotified[p.key] = already;
    if (!already && !p.ready && !p.otherGame && p.remainingMin != null && p.remainingMin <= s.nearEndMinutes) {
      nearNotified[p.key] = now;
      near.push(p);
    }
  }
  await setState({ nearNotified });
  if (near.length === 1) {
    const p = near[0];
    await notify('near', 'Drop quase pronto', `${dropLabel(p)}: faltam ~${Math.max(1, p.remainingMin)} min (${p.percent}%).`);
  } else if (near.length > 1) {
    await notify('near', `${near.length} drops quase prontos`, near.map((p) => `${p.name}: ~${Math.max(1, p.remainingMin)} min`).join('\n'));
  }

  // agenda um resgate extra logo após o próximo drop completar
  const next = progress.filter((p) => p.eta).sort((a, b) => a.eta - b.eta)[0];
  if (next) {
    const when = next.eta + 60_000;
    const regular = await chrome.alarms.get(ALARM.claim);
    if (!regular || when < regular.scheduledTime - 60_000) chrome.alarms.create(ALARM.claimEta, { when });
  }
}

/* ---------------- mensagens ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
  return true;
});

async function handleMessage(msg, sender) {
  const tabId = sender.tab?.id;
  switch (msg?.type) {
    // content scripts
    case 'hello': {
      if (tabId == null) return { role: null };
      const roles = await getRoles();
      const entry = roles[tabId];
      if (!entry) return { role: null };
      return { ...entry, settings: await getSettings() };
    }
    case 'probeResult':
      resolveWaiter(tabId, 'probeResult', msg);
      return { ok: true };
    case 'inventoryResult':
      resolveWaiter(tabId, 'inventoryResult', msg);
      return { ok: true };
    case 'streamReport': {
      const st = await getState();
      if (!st.enabled || tabId !== st.streamTabId) return { ok: true };
      const s = await getSettings();
      const ev = evaluate(s, msg, { strictGame: true });
      const info = { currentGame: msg.game || null, dropsEnabled: Boolean(msg.dropsEnabled) };
      if (ev.ok) {
        await setState({ ...info, status: st.onFallback ? 'fallback' : 'watching', statusText: '', offlineStrikes: 0, watchingSince: st.watchingSince || Date.now() });
      } else if (st.status !== 'waiting') {
        await setState(info);
        exclusive(() => findAndSwitch({ exclude: st.currentChannel, reason: describe(st.currentChannel, msg, ev) }));
      }
      return { ok: true };
    }
    case 'streamNavigated': {
      const st = await getState();
      if (st.enabled && tabId === st.streamTabId && msg.channel && msg.channel !== st.currentChannel) {
        exclusive(() => findAndSwitch({ exclude: st.currentChannel, reason: `${st.currentChannel} encerrou a live` }));
      }
      return { ok: true };
    }

    // popup / opções
    case 'start':
      await exclusive(start);
      return getState();
    case 'stop':
      await stop();
      return getState();
    case 'claimNow':
      exclusive(runClaim);
      return { ok: true };
    case 'checkNow':
      exclusive(liveCheck);
      return { ok: true };
    case 'focusWindow': {
      const st = await getState();
      if (await windowExists(st.windowId)) {
        await chrome.windows.update(st.windowId, { focused: true, state: 'normal' });
        if (st.streamTabId != null) await chrome.tabs.update(st.streamTabId, { active: true });
      }
      return { ok: true };
    }
    case 'setPrimary': {
      const s = await saveSettings({ primaryChannel: msg.channel });
      return { settings: s };
    }
    case 'clearLog':
      await setState({ claimedLog: [] });
      return { ok: true };
    default:
      return { error: 'unknown message' };
  }
}

/* ---------------- reações a mudanças ---------------- */

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync' || !changes.settings) return;
  const oldS = changes.settings.oldValue || {};
  const newS = changes.settings.newValue || {};
  const st = await getState();
  if (!st.enabled) return;

  if (['claimIntervalMin', 'liveCheckIntervalMin', 'primaryCheckIntervalMin'].some((k) => oldS[k] !== newS[k])) {
    await scheduleAlarms();
  }
  if (oldS.badgeProgress !== newS.badgeProgress) updateBadge(st);
  if (newS.gameName !== oldS.gameName) exclusive(liveCheck);
  if (oldS.muted !== newS.muted && (await tabExists(st.streamTabId))) {
    await chrome.tabs.update(st.streamTabId, { muted: Boolean(newS.muted) });
  }
  if (newS.primaryChannel && oldS.primaryChannel !== newS.primaryChannel) {
    exclusive(() => navigateStream(newS.primaryChannel, { isFallback: false, reason: 'Canal principal alterado' }));
  }
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  const st = await getState();
  if (!st.enabled || windowId !== st.windowId) return;
  await chrome.storage.session.set({ roles: {} });
  await setState({ windowId: null, streamTabId: null });
  await sleep(1500);
  if ((await getState()).enabled) exclusive(ensureWindow);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const roles = await getRoles();
  if (roles[tabId]) await clearRole(tabId);
});

chrome.runtime.onStartup.addListener(async () => {
  const st = await getState();
  const s = await getSettings();
  await chrome.storage.session.set({ roles: {} });
  await setState({ windowId: null, streamTabId: null, busy: '' });
  if (st.enabled && s.autoResume) exclusive(start);
  else await setState({ enabled: false, status: 'off', statusText: '' });
});

/**
 * Recarregar/atualizar a extensão apaga os alarmes e desliga os content scripts das abas abertas.
 * Se estava ligada, retoma: re-registra e recarrega a aba da stream (para o script novo entrar),
 * recria os alarmes e relê o inventário.
 */
async function resumeAfterUpdate() {
  const st = await getState();
  if (!st.enabled) return;
  if ((await windowExists(st.windowId)) && (await tabExists(st.streamTabId))) {
    await setRole(st.streamTabId, 'stream');
    await chrome.tabs.reload(st.streamTabId).catch(() => {});
    await setState({ busy: '', watchingSince: Date.now(), offlineStrikes: 0 });
    await scheduleAlarms();
  } else {
    await setState({ windowId: null, streamTabId: null, busy: '' });
    await start();
  }
  await runClaim();
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const st = await getState();
  updateBadge(st);
  if (reason === 'install') chrome.runtime.openOptionsPage();
  else exclusive(resumeAfterUpdate);
});

/** Rede de segurança: sempre que o service worker acorda, recria os alarmes se estiver ligada e eles sumiram. */
(async () => {
  const st = await getState();
  if (!st.enabled) return;
  const alarms = await chrome.alarms.getAll();
  const names = new Set(alarms.map((a) => a.name));
  if (![ALARM.live, ALARM.claim, ALARM.primary].every((n) => names.has(n))) await scheduleAlarms();
})().catch((e) => console.error('[DropWatcher]', e));

chrome.notifications.onClicked.addListener(async (id) => {
  if (!id.startsWith('dw-')) return;
  const st = await getState();
  if (await windowExists(st.windowId)) chrome.windows.update(st.windowId, { focused: true, state: 'normal' });
  chrome.notifications.clear(id);
});
