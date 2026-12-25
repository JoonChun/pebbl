/**
 * Vercel Serverless Function: POST /api/generate-character
 * - Verifies caller's Firebase Auth ID token against Firebase Auth
 * - Uses Gemini native image generation (default: gemini-3.1-flash-image, overridable via GEMINI_IMAGE_MODEL)
 * - Turns a user's uploaded photo (pet, selfie, plushie, etc.) into a cohesive Pebbl-style 3D figurine
 *   either as a 2x2 4-mood expression sheet ('quad': happy, steady, warn, danger) or a single figurine ('single')
 * - Uploaded photo is processed transiently in memory and never stored on the server
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_IMAGE_MODEL = 'gemini-3.1-flash-image';
const FALLBACK_IMAGE_MODELS = ['gemini-3.1-flash-image-preview', 'gemini-3.1-flash-lite-image'];
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_STYLES = new Set(['ceramic', 'plush', 'clay', 'voxel']);
const ALLOWED_MODES = new Set(['quad', 'single']);
const MAX_BASE64_LEN = 4500000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQ = 6;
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

function getStylePrompt(style) {
  if (style === 'plush') {
    return 'adorable handcrafted Korean cotton and wool-felt plushie doll with soft fuzzy minky fabric texture, embroidered eyes and rosy blush stitches, plump pillowy limbs, miniature knit clothing, and NO metal keyring loop on top';
  }
  if (style === 'clay') {
    return 'adorable handcrafted soft polymer clay stop-motion 3D figurine toy with smooth rounded edges, subtle tactile matte clay finish, and warm cozy Korean editorial aesthetics';
  }
  if (style === 'voxel') {
    return 'adorable cute minimalist 3D voxel / rounded cubic toy figurine with soft matte ceramic-like lighting, smooth beveled blocks, and warm Korean editorial aesthetics';
  }
  return 'adorable minimalist matte porcelain-ceramic 3D designer toy figurine in warm Korean/Japanese editorial style, smooth satin-matte finish, soft diffused daylight';
}

function buildCharacterPrompt(style, mode) {
  const styleDesc = getStylePrompt(style);
  const subjectRules = [
    'Look carefully at the main subject in the uploaded photo (whether it is a pet dog/cat/animal, a person/portrait, a plushie, or an object).',
    'Faithfully preserve the subject\'s most recognizable traits: fur color/markings, ear shape, breed, or for a person their hairstyle, glasses, facial vibe, and outfit palette.',
    `Transform the subject into a single cohesive full-body chibi ${styleDesc}.`,
    'CRITICAL BACKGROUND RULES (MUST FOLLOW):',
    '- Render on a 100% FLAT, SOLID, UNIFORM cool-neutral light gray background (#E4E7EC).',
    '- ABSOLUTELY NO floor shadows, NO cast shadows, NO gradient, NO vignette, NO props on the floor, NO grid lines, NO borders, NO frames, and NO text or labels anywhere.',
    '- Keep clean, crisp outer silhouettes with generous uniform #E4E7EC margin around the character so it can be cleanly isolated onto transparent PNG.'
  ];

  if (mode === 'single') {
    return [
      ...subjectRules,
      'Composition: One single full-body front-facing figurine centered cleanly in the 1:1 square frame with generous empty #E4E7EC margin on all four sides (occupying ~68% of canvas height), gentle warm happy smile, relaxed sitting or standing pose.'
    ].join('\n');
  }

  return [
    ...subjectRules,
    'Composition: Clean 2x2 character expression sheet showing the EXACT SAME figurine in 4 independent quadrants (invisible 2x2 grid, NO dividing lines, NO borders, NO text). Each figurine MUST stay strictly centered inside its own quadrant with generous #E4E7EC padding on all 4 sides and NEVER touch edges or cross into another quadrant:',
    '- Top-left quadrant (Happy / Budget comfortable): big joyful beaming smile, sparkling eyes, happily raising tiny paws/hands in celebration with a tiny sage-green leaf or sparkle accent.',
    '- Top-right quadrant (Steady / Calm): peaceful gentle smile, relaxed cozy upright sitting or standing pose.',
    '- Bottom-left quadrant (Warn / Over budget): cute sheepish worried expression with tiny furrowed brows, nervously tucking paws/hands together or on cheeks.',
    '- Bottom-right quadrant (Danger / Saving focus): cute determined focused expression wearing a tiny muted sage-teal headband or holding a tiny notebook, ready to save.'
  ].join('\n');
}

async function callGeminiImageModel(modelName, geminiKey, promptText, mimeType, rawBase64) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
  const resp = await fetch(url, {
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
        responseModalities: ['IMAGE'],
        imageConfig: {
          aspectRatio: '1:1'
        }
      }
    })
  });
  return resp;
}

function extractInlineImage(geminiJson) {
  const candidates = (geminiJson && Array.isArray(geminiJson.candidates)) ? geminiJson.candidates : [];
  for (let i = 0; i < candidates.length; i++) {
    const parts = (candidates[i] && candidates[i].content && Array.isArray(candidates[i].content.parts))
      ? candidates[i].content.parts
      : [];
    // Prefer non-thought final image part
    const nonThought = parts.find((p) => p && !p.thought && (p.inlineData || p.inline_data));
    const anyImg = nonThought || parts.find((p) => p && (p.inlineData || p.inline_data));
    if (anyImg) {
      const inline = anyImg.inlineData || anyImg.inline_data;
      if (inline && typeof inline.data === 'string' && inline.data.length > 100) {
        return {
          data: inline.data,
          mimeType: inline.mimeType || inline.mime_type || 'image/png'
        };
      }
    }
  }
  return null;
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
      error: 'Google 로그인 후 사진으로 AI 캐릭터를 만들 수 있습니다.'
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
      error: '잠시 동안 캐릭터 생성 요청이 많습니다. 10분 후 다시 시도해 주세요.'
    });
    return;
  }

  // 3. Check GEMINI_API_KEY
  const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!geminiKey) {
    res.status(503).json({
      ok: false,
      code: 'GEMINI_KEY_MISSING',
      error: 'Vercel 환경변수에 GEMINI_API_KEY가 아직 설정되지 않았습니다.'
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

  const style = ALLOWED_STYLES.has(body.style) ? body.style : 'ceramic';
  const mode = ALLOWED_MODES.has(body.mode) ? body.mode : 'quad';

  const mimeType = String(body.mimeType || 'image/jpeg').toLowerCase();
  if (!ALLOWED_MIMES.has(mimeType)) {
    res.status(400).json({ ok: false, error: 'JPG, PNG, WebP 사진만 사용할 수 있습니다.' });
    return;
  }

  let rawBase64 = String(body.imageBase64 || '').trim();
  const commaIdx = rawBase64.indexOf(',');
  if (rawBase64.startsWith('data:') && commaIdx !== -1) {
    rawBase64 = rawBase64.slice(commaIdx + 1);
  }
  if (!rawBase64 || rawBase64.length > MAX_BASE64_LEN) {
    res.status(400).json({ ok: false, error: '사진 크기가 비어 있거나 너무 큽니다. (최대 약 3MB)' });
    return;
  }

  const rawEnvModel = String(process.env.GEMINI_IMAGE_MODEL || DEFAULT_IMAGE_MODEL).trim();
  const primaryModel = /^[a-z0-9._-]+$/i.test(rawEnvModel) ? rawEnvModel : DEFAULT_IMAGE_MODEL;
  const candidateModels = [primaryModel].concat(FALLBACK_IMAGE_MODELS.filter((m) => m !== primaryModel));
  const promptText = buildCharacterPrompt(style, mode);

  try {
    let lastStatus = 502;
    let usedModel = primaryModel;
    let geminiJson = null;

    for (let i = 0; i < candidateModels.length; i++) {
      const m = candidateModels[i];
      usedModel = m;
      const resp = await callGeminiImageModel(m, geminiKey, promptText, mimeType, rawBase64);
      if (resp.ok) {
        geminiJson = await resp.json();
        break;
      }
      lastStatus = resp.status;
      const errText = await resp.text().catch(() => '');
      console.error('Gemini Image API error:', m, resp.status, errText.slice(0, 400));
      if (resp.status === 429) {
        const isFreeTierZero = /limit:\s*0|free_tier/i.test(errText);
        res.status(429).json({
          ok: false,
          code: isFreeTierZero ? 'IMAGE_BILLING_REQUIRED' : 'UPSTREAM_RATE_LIMITED',
          error: isFreeTierZero
            ? '현재 연결된 Gemini API 키(무료 플랜)에서는 이미지 생성 모델이 지원되지 않습니다. 제미나이 무료 프롬프트 복사 방식을 이용해 주세요.'
            : 'AI 이미지 생성 사용량 한도에 잠시 도달했습니다. 1분 후 다시 시도해 주세요.'
        });
        return;
      }
      // Retry fallback models only if model not found / unsupported (404 / 400)
      if (resp.status !== 404 && resp.status !== 400) {
        res.status(502).json({ ok: false, error: 'AI 캐릭터 생성 중 오류가 발생했습니다. (HTTP ' + resp.status + ')' });
        return;
      }
    }

    if (!geminiJson) {
      res.status(502).json({ ok: false, error: 'AI 이미지 생성 모델을 호출하지 못했습니다. (HTTP ' + lastStatus + ')' });
      return;
    }

    const img = extractInlineImage(geminiJson);
    if (!img) {
      const blockReason = geminiJson && geminiJson.promptFeedback && geminiJson.promptFeedback.blockReason;
      res.status(422).json({
        ok: false,
        error: blockReason
          ? '안전 정책에 의해 이 사진으로는 캐릭터를 생성할 수 없습니다. 다른 사진으로 시도해 주세요.'
          : 'AI가 캐릭터 이미지를 반환하지 못했습니다. 대상이 선명하게 나온 사진으로 다시 시도해 주세요.'
      });
      return;
    }

    res.status(200).json({
      ok: true,
      mode,
      style,
      model: usedModel,
      mimeType: img.mimeType,
      imageBase64: img.data
    });
  } catch (err) {
    console.error('generate-character handler error:', err);
    res.status(500).json({ ok: false, error: '캐릭터 생성 처리 중 서버 오류가 발생했습니다.' });
  }
};
