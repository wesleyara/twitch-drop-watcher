// Content script de twitch.tv/drops/inventory. Só age na aba aberta pela extensão:
// clica nos botões de resgate e informa o progresso dos drops em andamento.
(() => {
  // "Resgate agora", "Resgatar", "Claim Now", "Reivindicar", "Obtener", "Réclamer", "Einlösen"…
  const CLAIM_TEXT = /^(claim|resgat|reivindic|reclam|obten|réclam|einlös|abhol)/i;
  const SEL = {
    loggedIn: '[data-a-target="user-menu-toggle"]',
    loginButton: '[data-a-target="login-button"]',
    progress: '[role="progressbar"]',
    campaignLink: 'a[href*="/drops/campaigns"]',
    categoryLink: 'a[href*="/directory/category/"]',
  };
  const LOAD_TIMEOUT_MS = 30_000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const claimButtons = () =>
    [...document.querySelectorAll('button')].filter(
      (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && CLAIM_TEXT.test(b.textContent.trim()),
    );

  // drop de campanha encerrada: o card continua no inventário, com a barra parada e este aviso
  const UNAVAILABLE = /não está mais disponível|nao esta mais disponivel|no longer available|ya no está disponible|n'est plus disponible|nicht mehr verfügbar/i;

  // textos que não são nome de drop: botões, status, progresso, avisos e textos alternativos genéricos
  const NOT_NAME = /%|^(resgatado|claimed|ver |sobre |about )|ícone|icon|imagem|image|disponível|available/i;

  /** Sobe na árvore até achar o nome do drop: primeiro um texto curto, depois o alt da imagem. */
  function nameNear(el) {
    let node = el;
    for (let i = 0; i < 9 && node; i++, node = node.parentElement) {
      const p = [...node.querySelectorAll('p, h3, h4, h5')]
        .map((x) => x.textContent.trim())
        .find((t) => t && t.length < 80 && !CLAIM_TEXT.test(t) && !NOT_NAME.test(t));
      if (p) return p;
      const alt = [...node.querySelectorAll('img[alt]')].map((x) => x.alt.trim()).find((t) => t && !NOT_NAME.test(t));
      if (alt) return alt;
    }
    return 'Drop';
  }

  // "27% de 2 horas", "of 30 minutes", "1,5 h"…
  const DURATION_RE = /(\d+(?:[.,]\d+)?)\s*(horas?|hours?|hrs?|h|minutos?|minutes?|mins?)\b/i;

  function parseDuration(text) {
    const m = text.match(DURATION_RE);
    if (!m) return null;
    const n = Number(m[1].replace(',', '.'));
    return /^h/i.test(m[2]) ? n * 60 : n;
  }

  /** Procura a duração total do drop no menor bloco ao redor da barra que contenha um %. */
  function totalMinutesNear(bar) {
    let node = bar.parentElement;
    for (let i = 0; i < 6 && node; i++, node = node.parentElement) {
      // textContent: o "27% de 3 horas" fica num texto oculto, fora do innerText
      const text = node.textContent || '';
      if (text.length > 400) break;
      if (/%/.test(text)) {
        const after = text.slice(text.indexOf('%'));
        const total = parseDuration(after) ?? parseDuration(text);
        if (total) return total;
      }
    }
    return null;
  }

  /**
   * Bloco da campanha que contém o elemento: o menor ancestral com o link da campanha.
   * Dele saem o nome da campanha e o jogo (link "canal participante" → /directory/category/<slug>).
   */
  function campaignNear(el) {
    let node = el.parentElement;
    for (let i = 0; i < 14 && node; i++, node = node.parentElement) {
      const links = node.querySelectorAll(SEL.campaignLink);
      if (!links.length) continue;
      // vários links = subimos demais (várias campanhas juntas); fica sem campanha
      if (links.length > 1 && new Set([...links].map((a) => a.textContent.trim())).size > 1) break;
      const cat = node.querySelector(SEL.categoryLink);
      const slug = cat?.getAttribute('href').match(/\/directory\/category\/([^/?#]+)/)?.[1] || '';
      return { campaign: links[0].textContent.trim(), gameSlug: decodeURIComponent(slug) };
    }
    return { campaign: '', gameSlug: '' };
  }

  /** Identidade de cada drop: campanha + nome, com sufixo se repetir (mesmo nome na mesma campanha). */
  function withKeys(items) {
    const seen = {};
    return items.map((it) => {
      const base = `${it.campaign}|${it.name}`;
      seen[base] = (seen[base] || 0) + 1;
      return { ...it, key: seen[base] > 1 ? `${base}#${seen[base]}` : base };
    });
  }

  /** true se o aviso de indisponível está no bloco desta barra (e não em outro drop da página). */
  function isUnavailable(bar) {
    let node = bar.parentElement;
    for (let i = 0; i < 12 && node; i++, node = node.parentElement) {
      if (node.querySelectorAll(SEL.progress).length > 1) return false;
      if (UNAVAILABLE.test(node.textContent || '')) return true;
    }
    return false;
  }

  /** Maior bloco ao redor da barra que ainda não inclui outro drop (o card deste drop). */
  function cardOf(bar) {
    let card = bar;
    for (let node = bar.parentElement, i = 0; i < 12 && node; i++, node = node.parentElement) {
      if (node.querySelectorAll(SEL.progress).length > 1) break;
      card = node;
    }
    return card;
  }

  /** true se o card deste drop tem botão de resgate disponível. */
  const hasClaimButton = (bar) => claimButtons().some((b) => cardOf(bar).contains(b));

  function readProgress() {
    const items = [...document.querySelectorAll(SEL.progress)]
      .filter((bar) => !isUnavailable(bar))
      .map((bar) => {
        const now = Number(bar.getAttribute('aria-valuenow'));
        const max = Number(bar.getAttribute('aria-valuemax') || 100);
        if (!Number.isFinite(now) || !max) return null;
        const percent = Math.round((now / max) * 100);
        // em 100% sem botão de resgate = já resgatado; não conta mais como pendente
        if (percent >= 100 && !hasClaimButton(bar)) return null;
        return { name: nameNear(bar), ...campaignNear(bar), percent, totalMin: totalMinutesNear(bar) };
      })
      .filter(Boolean);
    return withKeys(items).slice(0, 30);
  }

  // O menu do usuário existe mesmo deslogado; o botão "Entrar" só aparece deslogado.
  function isLoggedIn() {
    if (location.pathname.startsWith('/login')) return false;
    return !document.querySelector(SEL.loginButton);
  }

  async function waitForContent() {
    const started = Date.now();
    // espera o app renderizar: botões de resgate, barras de progresso ou o menu do usuário
    while (Date.now() - started < LOAD_TIMEOUT_MS) {
      if (claimButtons().length || document.querySelector(SEL.progress)) return;
      if (location.pathname.startsWith('/login')) return;
      if (document.querySelector(SEL.loggedIn) && Date.now() - started > (isLoggedIn() ? 10_000 : 4_000)) return;
      await sleep(1000);
    }
  }

  async function run() {
    await waitForContent();
    await sleep(1500);

    const loggedIn = isLoggedIn();
    const claimed = [];
    if (loggedIn) {
      // a lista é relida a cada clique: a Twitch re-renderiza os cards depois de cada resgate
      const clicked = new WeakSet();
      for (let round = 0; round < 40; round++) {
        const btn = claimButtons().find((b) => !clicked.has(b));
        if (!btn) break;
        clicked.add(btn);
        claimed.push({ name: nameNear(btn), ...campaignNear(btn) });
        btn.click();
        await sleep(2500);
      }
    }
    if (claimed.length) await sleep(1500);
    chrome.runtime.sendMessage({ type: 'inventoryResult', loggedIn, claimed: withKeys(claimed), progress: readProgress() }).catch(() => {});
  }

  chrome.runtime
    .sendMessage({ type: 'hello' })
    .then((hello) => {
      if (hello?.role === 'inventory') run();
    })
    .catch(() => {});
})();
