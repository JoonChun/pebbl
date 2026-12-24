/**
 * Vercel Serverless Function: POST /api/quote
 * Fetches live/latest market prices for Korean (KRX stocks/ETFs) and US stocks/ETFs.
 * - Supports 6-char KRX tickers (e.g. 360750, 005930, 0000D0) via Naver Finance + Yahoo fallback
 * - Supports US tickers (e.g. AAPL, NVDA, VOO, QQQM) via Yahoo Finance + live USD/KRW conversion
 * - Supports ticker-less holdings by resolving stock/ETF code from Korean/English name via Naver autocomplete
 * - Uses short 8-second in-memory quote cache so 10-second live polling stays fast & gentle on upstreams
 */

const QUOTE_TTL_MS = 8 * 1000;
const FX_TTL_MS = 60 * 1000;
const RESOLVE_TTL_MS = 24 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQ = 60;
const FETCH_TIMEOUT_MS = 4500;

const quoteCache = new Map();
const resolveCache = new Map();
const rateBuckets = new Map();
let fxCache = { rate: 0, ts: 0 };

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8'
};

function checkRateLimit(ip) {
  const key = ip || 'anon';
  const now = Date.now();
  const prev = (rateBuckets.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (prev.length >= RATE_MAX_REQ) {
    rateBuckets.set(key, prev);
    return false;
  }
  prev.push(now);
  rateBuckets.set(key, prev);
  return true;
}

async function fetchJsonWithTimeout(url, headers) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: Object.assign({}, BROWSER_HEADERS, headers || {}),
      signal: ctrl.signal
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parsePriceNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[^\d.]/g, '');
    const n = Number(cleaned);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function isKrxCode(ticker) {
  const t = String(ticker || '').trim().toUpperCase().replace(/\.(KS|KQ)$/i, '');
  // Standard 6-digit KRX stock/ETF code (or newer 6-char alphanumeric KRX ETF code starting with digit)
  return /^[0-9][0-9A-Z]{5}$/.test(t);
}

function isUsTicker(ticker) {
  const t = String(ticker || '').trim().toUpperCase();
  return /^[A-Z]{1,5}([.-][A-Z]{1,2})?$/.test(t);
}

async function getUsdKrwRate() {
  const now = Date.now();
  if (fxCache.rate > 0 && now - fxCache.ts < FX_TTL_MS) {
    return fxCache.rate;
  }
  // 1) Naver marketindex FX_USDKRW
  const naverFx = await fetchJsonWithTimeout('https://api.stock.naver.com/marketindex/exchange/FX_USDKRW');
  const naverRate = parsePriceNumber(
    naverFx && (
      naverFx.exchangeInfo && naverFx.exchangeInfo.calcPrice ||
      naverFx.closePrice ||
      (naverFx.exchangeInfo && naverFx.exchangeInfo.closePrice)
    )
  );
  if (naverRate > 800 && naverRate < 3000) {
    fxCache = { rate: naverRate, ts: now };
    return naverRate;
  }

  // 2) Yahoo Finance USDKRW=X fallback
  const yData = await fetchJsonWithTimeout('https://query1.finance.yahoo.com/v8/finance/chart/USDKRW=X?interval=1d&range=1d');
  const yMeta = yData && yData.chart && yData.chart.result && yData.chart.result[0] && yData.chart.result[0].meta;
  const yRate = parsePriceNumber(yMeta && (yMeta.regularMarketPrice || yMeta.previousClose));
  if (yRate > 800 && yRate < 3000) {
    fxCache = { rate: yRate, ts: now };
    return yRate;
  }

  return fxCache.rate > 0 ? fxCache.rate : 1400;
}

async function fetchNaverDomesticQuote(code) {
  // Primary: Naver realtime domestic polling API (updates every second during KRX hours, includes after-hours/close)
  const poll = await fetchJsonWithTimeout(
    'https://polling.finance.naver.com/api/realtime/domestic/stock/' + encodeURIComponent(code),
    { Referer: 'https://m.stock.naver.com/' }
  );
  const d0 = poll && Array.isArray(poll.datas) && poll.datas[0];
  if (d0) {
    // Prefer live overMarketPrice if currently active and valid, else regular closePrice (live price during market hours)
    const over = d0.overMarketPriceInfo;
    const overPrice = over && over.overMarketStatus === 'OPEN' ? parsePriceNumber(over.overPrice) : 0;
    const regPrice = parsePriceNumber(d0.closePriceRaw || d0.closePrice);
    const price = overPrice || regPrice;
    if (price > 0) {
      return {
        price: Math.round(price),
        currency: 'KRW',
        source: 'naver_realtime',
        marketStatus: d0.marketStatus || ''
      };
    }
  }

  // Secondary: Naver mobile stock basic API
  const basic = await fetchJsonWithTimeout(
    'https://m.stock.naver.com/api/stock/' + encodeURIComponent(code) + '/basic',
    { Referer: 'https://m.stock.naver.com/' }
  );
  const bPrice = parsePriceNumber(basic && basic.closePrice);
  if (bPrice > 0) {
    return {
      price: Math.round(bPrice),
      currency: 'KRW',
      source: 'naver_basic',
      marketStatus: (basic && basic.marketStatus) || ''
    };
  }
  return null;
}

async function fetchYahooChartPrice(symbol) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?interval=1m&range=1d';
  const data = await fetchJsonWithTimeout(url);
  const res0 = data && data.chart && Array.isArray(data.chart.result) && data.chart.result[0];
  const meta = res0 && res0.meta;
  if (!meta) return null;
  const price = parsePriceNumber(meta.regularMarketPrice || meta.previousClose || meta.chartPreviousClose);
  if (price <= 0) return null;
  return {
    price: price,
    currency: String(meta.currency || 'USD').toUpperCase(),
    source: 'yahoo'
  };
}

async function resolveTickerByName(name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const cacheKey = clean.toLowerCase();
  const now = Date.now();
  const cached = resolveCache.get(cacheKey);
  if (cached && now - cached.ts < RESOLVE_TTL_MS) {
    return cached.val;
  }

  const ac = await fetchJsonWithTimeout(
    'https://ac.stock.naver.com/ac?q=' + encodeURIComponent(clean) + '&target=stock,etf,etn',
    { Referer: 'https://m.stock.naver.com/' }
  );
  const items = ac && Array.isArray(ac.items) ? ac.items : [];
  if (!items.length) {
    resolveCache.set(cacheKey, { val: null, ts: now });
    return null;
  }

  const normQuery = clean.replace(/\s+/g, '').toLowerCase();
  const hasKorean = /[가-힣]/.test(clean);

  // Prefer exact normalized name match first, then KOR domestic match if Korean query
  let best = items.find((it) => String(it.name || '').replace(/\s+/g, '').toLowerCase() === normQuery);
  if (!best && hasKorean) {
    best = items.find((it) => it.nationCode === 'KOR' && isKrxCode(it.code));
  }
  if (!best) {
    best = items[0];
  }
  if (!best || !best.code) {
    resolveCache.set(cacheKey, { val: null, ts: now });
    return null;
  }

  const resolved = {
    code: String(best.code).trim().toUpperCase(),
    reutersCode: String(best.reutersCode || '').trim(),
    nationCode: String(best.nationCode || '').toUpperCase(),
    name: String(best.name || '')
  };
  resolveCache.set(cacheKey, { val: resolved, ts: now });
  return resolved;
}

async function fetchNaverOverseasQuote(symbol, knownReutersCode) {
  let reutersCode = knownReutersCode || '';
  if (!reutersCode) {
    const ac = await fetchJsonWithTimeout(
      'https://ac.stock.naver.com/ac?q=' + encodeURIComponent(symbol) + '&target=stock,etf,etn',
      { Referer: 'https://m.stock.naver.com/' }
    );
    const items = ac && Array.isArray(ac.items) ? ac.items : [];
    const upper = String(symbol || '').trim().toUpperCase();
    const match = items.find((it) => String(it.code || '').toUpperCase() === upper && it.reutersCode) ||
      items.find((it) => it.nationCode === 'USA' && it.reutersCode);
    if (match && match.reutersCode) {
      reutersCode = String(match.reutersCode).trim();
    }
  }

  const candidates = reutersCode
    ? [reutersCode]
    : [symbol + '.O', symbol + '.N', symbol + '.K', symbol + '.A'];

  for (let i = 0; i < candidates.length; i++) {
    const rc = candidates[i];
    const data = await fetchJsonWithTimeout(
      'https://api.stock.naver.com/stock/' + encodeURIComponent(rc) + '/basic',
      { Referer: 'https://m.stock.naver.com/' }
    );
    if (!data) continue;
    const over = data.overMarketPriceInfo;
    const overPrice = over && over.overMarketStatus === 'OPEN' ? parsePriceNumber(over.overPrice) : 0;
    const regPrice = parsePriceNumber(data.closePrice);
    const rawPrice = overPrice || regPrice;
    if (rawPrice > 0) {
      const currency = String((data.currencyType && data.currencyType.code) || 'USD').toUpperCase();
      return {
        rawPrice: rawPrice,
        currency: currency,
        source: 'naver_worldstock',
        marketStatus: data.marketStatus || ''
      };
    }
  }
  return null;
}

async function fetchQuoteForItem(item) {
  let rawTicker = String((item && item.ticker) || '').trim().toUpperCase();
  const rawName = String((item && item.name) || '').trim();
  let resolvedTicker = '';
  let resolvedMeta = null;

  if (!rawTicker && rawName) {
    resolvedMeta = await resolveTickerByName(rawName);
    if (resolvedMeta && resolvedMeta.code) {
      rawTicker = resolvedMeta.code;
      resolvedTicker = resolvedMeta.code;
    }
  }

  if (!rawTicker) return null;

  const cacheKey = rawTicker;
  const now = Date.now();
  const hit = quoteCache.get(cacheKey);
  if (hit && now - hit.ts < QUOTE_TTL_MS) {
    return Object.assign({}, hit.val, resolvedTicker ? { resolvedTicker } : {});
  }

  let result = null;

  if (isKrxCode(rawTicker)) {
    const code = rawTicker.replace(/\.(KS|KQ)$/i, '');
    result = await fetchNaverDomesticQuote(code);
    if (!result) {
      const yKs = await fetchYahooChartPrice(code + '.KS');
      const yKr = yKs || await fetchYahooChartPrice(code + '.KQ');
      if (yKr && yKr.price > 0) {
        result = { price: Math.round(yKr.price), currency: 'KRW', source: 'yahoo_kr' };
      }
    }
  } else if (isUsTicker(rawTicker)) {
    let overseas = await fetchNaverOverseasQuote(rawTicker, resolvedMeta && resolvedMeta.reutersCode);
    if (!overseas) {
      const yahooSym = rawTicker.replace('.', '-');
      const yUs = await fetchYahooChartPrice(yahooSym);
      if (yUs && yUs.price > 0) {
        overseas = { rawPrice: yUs.price, currency: yUs.currency, source: 'yahoo_us', marketStatus: '' };
      }
    }
    if (overseas && overseas.rawPrice > 0) {
      if (overseas.currency === 'USD') {
        const fx = await getUsdKrwRate();
        result = {
          price: Math.round(overseas.rawPrice * fx),
          rawPrice: overseas.rawPrice,
          currency: 'USD',
          fxRate: Math.round(fx * 100) / 100,
          source: overseas.source,
          marketStatus: overseas.marketStatus || ''
        };
      } else {
        result = {
          price: Math.round(overseas.rawPrice),
          rawPrice: overseas.rawPrice,
          currency: overseas.currency,
          source: overseas.source,
          marketStatus: overseas.marketStatus || ''
        };
      }
    }
  }

  if (result && result.price > 0) {
    quoteCache.set(cacheKey, { val: result, ts: now });
    return Object.assign({}, result, resolvedTicker ? { resolvedTicker } : {});
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'POST 요청만 지원합니다.' });
  }

  const ip = String(req.headers['x-forwarded-for'] || req.socket && req.socket.remoteAddress || '').split(',')[0].trim();
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ ok: false, error: '시세 요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  const items = body && Array.isArray(body.items) ? body.items.slice(0, 40) : [];
  if (!items.length) {
    return res.status(200).json({ ok: true, quotes: {}, updatedAt: new Date().toISOString() });
  }

  const settled = await Promise.all(
    items.map(async (it) => {
      const id = String((it && it.id) || (it && it.ticker) || (it && it.name) || '');
      if (!id) return null;
      const q = await fetchQuoteForItem(it);
      return q ? { id, quote: q } : null;
    })
  );

  const quotes = {};
  let fxRate = fxCache.rate > 0 ? Math.round(fxCache.rate * 100) / 100 : null;
  settled.forEach((entry) => {
    if (!entry) return;
    quotes[entry.id] = entry.quote;
    if (entry.quote.fxRate) fxRate = entry.quote.fxRate;
  });

  return res.status(200).json({
    ok: true,
    quotes,
    fxRate,
    updatedAt: new Date().toISOString()
  });
};
