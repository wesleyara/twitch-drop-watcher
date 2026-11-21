// Content script das páginas de canal. Só age em abas abertas pela extensão
// (papel "stream" ou "probe"); nas suas abas normais da Twitch não faz nada.
(() => {
  // Seletores centralizados: se a Twitch mudar o layout, ajuste aqui.
  const SEL = {
    liveBadge: '.tw-channel-status-text-indicator, [data-a-target="live-indicator"]',
    viewers: '[data-a-target="animated-channel-viewers-count"], [data-a-target="channel-viewers-count"]',
    game: '[data-a-target="stream-game-link"]',
    tags: 'a[href*="/tags/"], [data-a-target*="tag"]',
    overlays: [
      '[data-a-target="player-overlay-mature-accept"]',
      '[data-a-target="content-classification-gate-overlay-start-watching-button"]',
      '[data-a-target="player-overlay-play-button"]',
    ],
  };
  const LIVE_TEXT = /^(live|ao vivo|en vivo|en direct|live now|direto|aovivo)$/i;
  const DETECT_TIMEOUT_MS = 25_000;

  const channelOfPage = () => (location.pathname.split('/')[1] || '').toLowerCase();

  function isLive() {
    if (document.querySelector(SEL.viewers)) return true;
    for (const el of document.querySelectorAll(SEL.liveBadge)) {
      if (LIVE_TEXT.test(el.textContent.trim())) return true;
    }
    return false;
  }

  /** Categoria atual da live: nome exibido e slug do link (/directory/category/<slug>). */
  function currentGame() {
    const a = document.querySelector(SEL.game);
    if (!a) return { game: gameFromMeta(), slug: null };
    const slug = (a.getAttribute('href') || '').split('/').filter(Boolean).pop() || null;
    return { game: a.textContent.trim() || null, slug };
  }

  /** Fallback: a descrição do HTML termina com "| Transmitindo <jogo>." quando a página foi carregada ao vivo. */
  function gameFromMeta() {
    const desc = document.querySelector('meta[name="description"]')?.content || '';
    if (!desc.includes('|')) return null;
    return desc.split('|').pop().trim()
      .replace(/^(transmitindo|streaming|transmitiendo|en train de streamer|streamt)\s+/i, '')
      .replace(/\.$/, '').trim() || null;
  }

  function dropsEnabled() {
    return [...document.querySelectorAll(SEL.tags)].some((t) => /drops\s*(ativados|enabled|activados|activ)/i.test(t.textContent));
  }

  function snapshot() {
    return { live: isLive(), playing: isPlaying(), channel: channelOfPage(), ...currentGame(), dropsEnabled: dropsEnabled() };
  }

  function isPlaying() {
    const v = document.querySelector('video');
    return Boolean(v && !v.paused && v.readyState >= 2);
  }

  /** Espera até detectar "ao vivo" ou estourar o tempo. */
  function detectLive(timeout = DETECT_TIMEOUT_MS) {
    return new Promise((resolve) => {
      const started = Date.now();
      let liveSince = 0;
      const tick = () => {
        if (isLive()) {
          // já ao vivo: espera a categoria aparecer (até ~6 s) para validar o jogo
          liveSince ||= Date.now();
          if (document.querySelector(SEL.game) || Date.now() - liveSince > 15000) return resolve(true);
        } else if (Date.now() - started > timeout) return resolve(false);
        setTimeout(tick, 1000);
      };
      tick();
    });
  }

  /* -------- preferências do player: aplica e depois restaura as suas -------- */

  function swapPlayerPrefs(settings) {
    const prefs = {};
    if (settings.quality !== 'auto') prefs['video-quality'] = JSON.stringify({ default: settings.quality });
    if (settings.muted) prefs['video-muted'] = JSON.stringify({ default: true });

    const originals = {};
    try {
      for (const [k, v] of Object.entries(prefs)) {
        originals[k] = localStorage.getItem(k);
        localStorage.setItem(k, v);
      }
    } catch {
      return;
    }

    // Quando o player já leu as preferências, devolve os valores originais
    // para não afetar a sua navegação normal na Twitch.
    const started = Date.now();
    const restore = () => {
      if (!isPlaying() && Date.now() - started < 45_000) return setTimeout(restore, 1500);
      setTimeout(() => {
        try {
          for (const [k, v] of Object.entries(originals)) {
            if (v == null) localStorage.removeItem(k);
            else localStorage.setItem(k, v);
          }
        } catch {}
      }, 3000);
    };
    restore();
  }

  /* -------- cliques automáticos em avisos e play -------- */

  function startOverlayWatcher() {
    setInterval(() => {
      for (const sel of SEL.overlays) {
        const btn = document.querySelector(sel);
        if (btn && btn.offsetParent !== null) btn.click();
      }
      const v = document.querySelector('video');
      if (v && v.paused && isLive()) v.play().catch(() => {});
    }, 3000);
  }

  /* -------- detecção de navegação interna (raid) -------- */

  function watchNavigation() {
    let last = channelOfPage();
    setInterval(() => {
      const now = channelOfPage();
      if (now !== last) {
        last = now;
        chrome.runtime.sendMessage({ type: 'streamNavigated', channel: now }).catch(() => {});
      }
    }, 2000);
  }

  async function main() {
    let hello;
    try {
      hello = await chrome.runtime.sendMessage({ type: 'hello' });
    } catch {
      return;
    }
    if (!hello?.role) return;
    const { role, settings } = hello;

    swapPlayerPrefs(settings);

    if (role === 'probe') {
      if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
      const live = await detectLive();
      chrome.runtime.sendMessage({ type: 'probeResult', ...snapshot(), live }).catch(() => {});
      return;
    }

    if (role === 'stream') {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg?.type === 'getStatus') {
          sendResponse(snapshot());
        }
      });
      if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
      if (settings.autoClickOverlays) startOverlayWatcher();
      watchNavigation();
      const live = await detectLive();
      chrome.runtime.sendMessage({ type: 'streamReport', ...snapshot(), live }).catch(() => {});
    }
  }

  main();
})();
