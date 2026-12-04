// Configurações compartilhadas entre service worker, popup e página de opções.

export const DEFAULTS = Object.freeze({
  primaryChannel: '',
  fallbackChannels: [],
  gameName: '', // vazio = aceita qualquer categoria
  claimIntervalMin: 5,
  liveCheckIntervalMin: 1,
  primaryCheckIntervalMin: 5,
  offlineStrikes: 2,
  quality: '160p30', // '160p30' | '360p30' | '480p30' | 'auto'
  muted: true,
  windowSize: 'small', // 'small' | 'medium' | 'large'
  windowState: 'normal', // 'normal' | 'minimized'
  autoResume: true,
  stopWhenDone: true, // desliga e fecha a stream quando os drops do jogo acabarem
  autoClickOverlays: true,
  notifyClaim: true,
  notifySwitch: true,
  notifyAllOffline: true,
  notifyErrors: true,
  notifyNearEnd: true,
  nearEndMinutes: 10,
  badgeProgress: true,
  theme: 'system', // 'system' | 'dark' | 'light'
});

export const WINDOW_SIZES = Object.freeze({
  small: { width: 640, height: 420 },
  medium: { width: 960, height: 620 },
  large: { width: 1280, height: 800 },
});

export const LIMITS = Object.freeze({
  claimIntervalMin: [1, 60],
  liveCheckIntervalMin: [0.5, 15],
  primaryCheckIntervalMin: [1, 60],
  offlineStrikes: [1, 5],
  nearEndMinutes: [1, 60],
});

/** Normaliza nome/slug de jogo: "League of Legends" e "league-of-legends" viram "leagueoflegends". */
export function normalizeGame(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** true se a categoria da live (nome ou slug) corresponde ao jogo configurado. Sem jogo configurado, aceita tudo. */
export function gameMatches(target, game, slug) {
  const t = normalizeGame(target);
  if (!t) return true;
  return [game, slug].map(normalizeGame).some((g) => g && (g === t || g.includes(t)));
}

const CHANNEL_RE = /^[a-z0-9_]{2,25}$/;

/** Aceita "nome", "@nome" ou uma URL da Twitch e devolve o login normalizado (ou ''). */
export function normalizeChannel(input) {
  if (!input) return '';
  let v = String(input).trim().toLowerCase();
  v = v.replace(/^https?:\/\//, '').replace(/^(www\.|m\.)?twitch\.tv\//, '').replace(/^@/, '');
  v = v.split(/[/?#]/)[0];
  return CHANNEL_RE.test(v) ? v : '';
}

function clamp(n, [min, max], fallback) {
  const x = Number(n);
  if (!Number.isFinite(x)) return fallback;
  return Math.min(max, Math.max(min, x));
}

export function sanitize(raw) {
  const s = { ...DEFAULTS, ...(raw || {}) };
  s.primaryChannel = normalizeChannel(s.primaryChannel);
  s.fallbackChannels = [...new Set((Array.isArray(s.fallbackChannels) ? s.fallbackChannels : [])
    .map(normalizeChannel)
    .filter((c) => c && c !== s.primaryChannel))];
  for (const [k, range] of Object.entries(LIMITS)) s[k] = clamp(s[k], range, DEFAULTS[k]);
  s.offlineStrikes = Math.round(s.offlineStrikes);
  s.nearEndMinutes = Math.round(s.nearEndMinutes);
  s.gameName = String(s.gameName || '').trim().slice(0, 80);
  if (!['160p30', '360p30', '480p30', 'auto'].includes(s.quality)) s.quality = DEFAULTS.quality;
  if (!WINDOW_SIZES[s.windowSize]) s.windowSize = DEFAULTS.windowSize;
  if (!['normal', 'minimized'].includes(s.windowState)) s.windowState = DEFAULTS.windowState;
  if (!['system', 'dark', 'light'].includes(s.theme)) s.theme = DEFAULTS.theme;
  for (const k of ['muted', 'autoResume', 'stopWhenDone', 'autoClickOverlays', 'notifyClaim', 'notifySwitch', 'notifyAllOffline', 'notifyErrors', 'notifyNearEnd', 'badgeProgress']) {
    s[k] = Boolean(s[k]);
  }
  // remove chaves desconhecidas
  return Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k]]));
}

export async function getSettings() {
  const { settings } = await chrome.storage.sync.get('settings');
  return sanitize(settings);
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = sanitize({ ...current, ...patch });
  await chrome.storage.sync.set({ settings: next });
  return next;
}

export async function resetSettings() {
  await chrome.storage.sync.set({ settings: { ...DEFAULTS } });
  return { ...DEFAULTS };
}

export function applyTheme(theme, root = document.documentElement) {
  if (theme === 'dark' || theme === 'light') root.dataset.theme = theme;
  else delete root.dataset.theme;
}
