/**
 * Vercel Serverless Function: POST /api/scan-image
 * - Verifies caller's Firebase Auth ID token against the project's Firebase Auth endpoint
 * - Uses Gemini 3.5 Flash-Lite (default, overridable via GEMINI_MODEL env var) multimodal vision with structured JSON schema
 * - Supports two modes:
 *     1) 'receipt': extracts 1 or more transactions from Korean receipts / card / app screenshots
 *     2) 'isa': extracts ETF / stock holdings (name, ticker, qty, avgPrice, currentPrice) from brokerage screenshots
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LEN = 4500000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQ = 25;
const rateBuckets = new Map();

let cachedFirebaseApiKey = null;

function getFirebaseWebApiKey() {
  if (cachedFirebaseApiKey) return cachedFirebaseApiKey;
  try {
    const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.apiKey) {
      cachedFirebaseApiKey = String(parsed.apiKey);
      return cachedFirebaseApiKey;
    }
  } catch (e) {
    // Fallback to env if provided
  }
  return process.env.FIREBASE_WEB_API_KEY || '';
}

function checkRateLimit(uid) {
  const now = Date.now();
  const prev = (rateBuckets.get(uid) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (prev.length >= RATE_MAX_REQ) {
    rateBuckets.set(uid, prev);
    return false;
  }
  prev.push(now);
  rateBuckets.set(uid, prev);
  return true;
}

async function verifyFirebaseIdToken(idToken) {
  const apiKey = getFirebaseWebApiKey();
  if (!apiKey) throw new Error('Firebase 설정을 확인할 수 없습니다.');
  const resp = await fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(apiKey),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken })
    }
  );
  if (!resp.ok) return null;
  const data = await resp.json();
  const user = data && Array.isArray(data.users) ? data.users[0] : null;
  return user && user.localId ? user.localId : null;
}

function buildReceiptPrompt(today, paymentMethods) {
  const methodsStr = Array.isArray(paymentMethods) && paymentMethods.length
    ? paymentMethods.slice(0, 12).join(', ')
    : '체크/생활비, 신용카드, 계좌이체, 현금';
  return [
    '당신은 한국 가계부 앱 "피블(pebbl)"의 영수증·결제 화면 분석 AI입니다.',
    `오늘 날짜는 ${today}입니다. 이미지에서 확인되는 모든 지출·수입·저축 결제 내역을 JSON으로 추출하세요.`,
    '규칙:',
    '1. 카드사 앱 이용내역, 토스/카카오페이/배민/쿠팡 결제 화면, 종이 영수증, 계좌 이체 내역 모두 지원합니다. 화면에 여러 건이 보이면 전부 추출하세요.',
    '2. date는 반드시 YYYY-MM-DD 형식입니다. 연도가 생략된 "12/22" 같은 날짜는 오늘 날짜 기준 가장 자연스러운 연도로 보완하고, 날짜가 아예 안 보이면 오늘 날짜를 쓰세요.',
    '3. amount는 할인·쿠폰 적용 후 실제 최종 결제 금액(양수 원화 정수)만 넣으세요. 총액 외에 개별 영수증 품목들은 합치지 말고, 영수증 1장이면 최종 합계 1건(가맹점명)으로 정리하세요.',
    '4. 취소/환불/승인취소 항목이면 isCancel을 true로 표시하세요.',
    `5. paymentMethod는 가능한 경우 사용자의 결제수단 목록(${methodsStr}) 중 가장 일치하는 이름으로 매칭하고, 안 보이면 "체크/생활비"를 사용하세요.`,
    '6. category는 반드시 ["변동 생활비", "고정비(신용카드)", "고정비(자동이체)", "기부", "비상금/저축", "부채 상환", "소득"] 중 하나를 선택하세요. (헌금·십일조·후원·성금 등은 "기부")',
    '7. 결제 내역이 전혀 없는 이미지면 items를 빈 배열 []로 반환하세요.'
  ].join('\n');
}

function buildIsaPrompt() {
  return [
    '당신은 한국 개인 투자 포트폴리오 앱 "피블(pebbl)"의 증권사 잔고 스크린샷 분석 AI입니다.',
    '이미지(토스증권, 미래에셋, 키움, 삼성, KB, NH나무, 한국투자 등 ISA·주식 잔고 화면)에서 보이는 모든 보유 종목(ETF·주식)을 JSON으로 추출하세요.',
    '규칙:',
    '1. name: 화면에 적힌 정확한 종목명 (예: "TIGER 미국S&P500", "삼성전자", "ACE 미국배당다우존스").',
    '2. ticker: 6자리 종목코드(예: "360750")나 영문 티커(예: "SCHD", "QQQ")가 보이면 입력하고, 화면에 없으면 빈 문자열 ""로 두세요.',
    '3. qty: 보유 수량(숫자, 소수점 주식도 허용).',
    '4. avgPrice: 1주당 평균 매입가(원화 숫자). 평단가가 안 보이고 총 매입금액과 수량만 보이면 (총 매입금액 / qty)로 계산하세요.',
    '5. currentPrice: 1주당 현재가(원화 숫자). 현재가가 안 보이고 평가금액과 수량만 보이면 (평가금액 / qty)로 계산하고, 둘 다 없으면 avgPrice와 같게 두세요.',
    '6. 달러($) 표시 종목이라면 원화 환산 금액이 화면에 있을 경우 원화 기준을 우선 사용하세요.',
    '7. 종목이 보이지 않거나 요약 헤더만 있는 경우 holdings를 빈 배열 []로 반환하세요.'
  ].join('\n');
}

const RECEIPT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          date: { type: 'STRING' },
          item: { type: 'STRING' },
          amount: { type: 'NUMBER' },
          category: { type: 'STRING' },
          paymentMethod: { type: 'STRING' },
          memo: { type: 'STRING' },
          isCancel: { type: 'BOOLEAN' }
        },
        required: ['date', 'item', 'amount', 'category', 'paymentMethod']
      }
    }
  },
  required: ['items']
};

const ISA_SCHEMA = {
  type: 'OBJECT',
  properties: {
    holdings: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          ticker: { type: 'STRING' },
          qty: { type: 'NUMBER' },
          avgPrice: { type: 'NUMBER' },
          currentPrice: { type: 'NUMBER' }
        },
        required: ['name', 'qty', 'avgPrice', 'currentPrice']
      }
    }
  },
  required: ['holdings']
};

function sanitizeDate(d, fallback) {
  const s = String(d || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return fallback;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'POST 요청만 지원합니다.' });
    return;
  }

  // 1. Verify Firebase Auth ID Token
  const authHeader = String(req.headers.authorization || '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) {
    res.status(401).json({
      ok: false,
      code: 'AUTH_REQUIRED',
      error: 'Google 로그인 후 스크린샷 AI 스캔 기능을 사용할 수 있습니다.'
    });
    return;
  }

  let uid = null;
  try {
    uid = await verifyFirebaseIdToken(idToken);
  } catch (err) {
    res.status(500).json({ ok: false, error: '인증 확인 중 오류가 발생했습니다.' });
    return;
  }
  if (!uid) {
    res.status(401).json({
      ok: false,
      code: 'INVALID_TOKEN',
      error: '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.'
    });
    return;
  }

  // 2. Per-user rate limit
  if (!checkRateLimit(uid)) {
    res.status(429).json({
      ok: false,
      code: 'RATE_LIMITED',
      error: '잠시 동안 스캔 요청이 많습니다. 몇 분 뒤 다시 시도해 주세요.'
    });
    return;
  }

  // 3. Check GEMINI_API_KEY
  const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!geminiKey) {
    res.status(503).json({
      ok: false,
      code: 'GEMINI_KEY_MISSING',
      error: 'Vercel 환경변수에 GEMINI_API_KEY가 아직 설정되지 않았습니다. Google AI Studio에서 무료 키를 발급받아 Vercel에 등록해 주세요.'
    });
    return;
  }

  // 4. Parse & validate request body
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, error: '잘못된 요청 형식입니다.' });
    return;
  }

  const mode = body.mode === 'isa' ? 'isa' : (body.mode === 'receipt' ? 'receipt' : null);
  if (!mode) {
    res.status(400).json({ ok: false, error: 'mode는 receipt 또는 isa여야 합니다.' });
    return;
  }

  const mimeType = String(body.mimeType || 'image/jpeg').toLowerCase();
  if (!ALLOWED_MIMES.has(mimeType)) {
    res.status(400).json({ ok: false, error: 'JPG, PNG, WebP 이미지만 스캔할 수 있습니다.' });
    return;
  }

  let rawBase64 = String(body.imageBase64 || '').trim();
  const commaIdx = rawBase64.indexOf(',');
  if (rawBase64.startsWith('data:') && commaIdx !== -1) {
    rawBase64 = rawBase64.slice(commaIdx + 1);
  }
  if (!rawBase64 || rawBase64.length > MAX_BASE64_LEN) {
    res.status(400).json({ ok: false, error: '이미지 크기가 비어 있거나 너무 큽니다. (최대 약 3MB)' });
    return;
  }

  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(body.today || ''))
    ? String(body.today)
    : new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

  const promptText = mode === 'isa'
    ? buildIsaPrompt()
    : buildReceiptPrompt(today, body.paymentMethods);
  const schema = mode === 'isa' ? ISA_SCHEMA : RECEIPT_SCHEMA;

  // 5. Call Gemini 3.x Vision (default: gemini-3.5-flash-lite, overridable via GEMINI_MODEL)
  const rawModel = String(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const geminiModel = /^[a-z0-9._-]+$/i.test(rawModel) ? rawModel : DEFAULT_GEMINI_MODEL;

  try {
    const geminiResp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiKey
        },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: promptText },
                { inlineData: { mimeType, data: rawBase64 } }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: schema
          }
        })
      }
    );

    if (!geminiResp.ok) {
      const errText = await geminiResp.text().catch(() => '');
      console.error('Gemini API error:', geminiModel, geminiResp.status, errText.slice(0, 400));
      if (geminiResp.status === 429) {
        res.status(429).json({ ok: false, error: 'AI 무료 사용량 한도에 잠시 도달했습니다. 1분 후 다시 시도해 주세요.' });
        return;
      }
      res.status(502).json({ ok: false, error: 'AI 이미지 분석 중 오류가 발생했습니다. (HTTP ' + geminiResp.status + ')' });
      return;
    }

    const geminiJson = await geminiResp.json();
    const candidateParts =
      geminiJson &&
      geminiJson.candidates &&
      geminiJson.candidates[0] &&
      geminiJson.candidates[0].content &&
      Array.isArray(geminiJson.candidates[0].content.parts)
        ? geminiJson.candidates[0].content.parts
        : [];
    const textPart =
      candidateParts.find((p) => p && !p.thought && typeof p.text === 'string' && p.text.trim()) ||
      candidateParts.find((p) => p && typeof p.text === 'string' && p.text.trim());
    const candidateText = textPart ? textPart.text : '';

    if (!candidateText) {
      res.status(200).json({ ok: true, mode, model: geminiModel, items: [], holdings: [] });
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(candidateText);
    } catch (e) {
      res.status(502).json({ ok: false, error: 'AI 응답을 해석하지 못했습니다. 선명한 이미지로 다시 시도해 주세요.' });
      return;
    }

    if (mode === 'receipt') {
      const items = (Array.isArray(parsed.items) ? parsed.items : [])
        .map((it) => ({
          date: sanitizeDate(it.date, today),
          item: String(it.item || '').trim().slice(0, 120),
          amount: Math.round(Math.abs(Number(it.amount || 0))),
          category: String(it.category || '변동 생활비').trim().slice(0, 60),
          paymentMethod: String(it.paymentMethod || '체크/생활비').trim().slice(0, 60),
          memo: String(it.memo || '').trim().slice(0, 200),
          isCancel: !!it.isCancel
        }))
        .filter((it) => it.item && it.amount > 0);
      res.status(200).json({ ok: true, mode, model: geminiModel, items });
      return;
    }

    const holdings = (Array.isArray(parsed.holdings) ? parsed.holdings : [])
      .map((h) => {
        const qty = Math.max(0, Number(h.qty || 0));
        const avgPrice = Math.round(Math.max(0, Number(h.avgPrice || 0)));
        const currentPrice = Math.round(Math.max(0, Number(h.currentPrice || avgPrice || 0)));
        return {
          name: String(h.name || '').trim().slice(0, 100),
          ticker: String(h.ticker || '').trim().slice(0, 24),
          qty: Number(qty.toFixed(6)),
          avgPrice,
          currentPrice
        };
      })
      .filter((h) => h.name && h.qty > 0);

    res.status(200).json({ ok: true, mode, model: geminiModel, holdings });
  } catch (err) {
    console.error('scan-image handler error:', err);
    res.status(500).json({ ok: false, error: '서버 처리 중 오류가 발생했습니다.' });
  }
};
