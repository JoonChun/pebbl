/**
 * pebbl (피블) 3D-Styled Financial-State Character & Room Studio Engine
 *
 * Renders a frameless, borderless 3D-shaded companion directly on the open canvas
 * (Home) or inside an architectural Room & Studio Workspace (Character Room),
 * reacting to 4 financial states (mood) AND evolving visually across Lv.1 ~ Lv.4:
 *   - 'happy'  : 예산 여유
 *   - 'steady' : 예산 보통
 *   - 'warn'   : 예산 초과
 *   - 'danger' : 상환 필요
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'pebbl_character_config_v1';
  const LEGACY_STORAGE_KEY = 'chagok_character_config_v1';
  const GROWTH_HIGHWATER_KEY = 'pebbl_growth_highwater_v1';
  const OWNER_SESSION_KEY = 'pebbl_owner_session_v1';
  const OWNER_EMAIL_HASH = '4989d22e';
  let uidCounter = 0;
  let modelViewerLoading = false;

  const DEFAULT_CONFIG = {
    preset: 'pebble', // 'pebble' | 'sprout' | 'pixel' | 'custom' | (owner-only 'pebbot')
    name: '',
    room: {
      theme: 'studio', // 'studio' | 'sunroom' | 'desk' | 'night'
      props: ['rug', 'lamp', 'plant'],
      note: ''
    },
    stage: {
      scale: 1,
      offsetY: 0,
      shadowOpacity: 1
    },
    customImages: {
      default: '',
      happy: '',
      steady: '',
      warn: '',
      danger: ''
    },
    stageImages: {
      lv1: '',
      lv2: '',
      lv3: '',
      lv4: ''
    },
    model3d: {
      url: '',
      clips: {
        happy: 'cheer',
        steady: 'idle',
        warn: 'alert',
        danger: 'focus'
      }
    }
  };

  const STATE_META = {
    happy: {
      label: '예산 여유',
      topLight: '#6EE7B7', topMid: '#10B981', topDeep: '#047857',
      bounce: 'rgba(16, 185, 129, 0.22)'
    },
    steady: {
      label: '예산 보통',
      topLight: '#5EEAD4', topMid: '#0F766E', topDeep: '#115E59',
      bounce: 'rgba(15, 118, 110, 0.18)'
    },
    warn: {
      label: '예산 초과',
      topLight: '#FDE68A', topMid: '#D97706', topDeep: '#92400E',
      bounce: 'rgba(217, 119, 6, 0.20)'
    },
    danger: {
      label: '상환 필요',
      topLight: '#FCA5A5', topMid: '#DC2626', topDeep: '#991B1B',
      bounce: 'rgba(220, 38, 38, 0.18)'
    }
  };

  const PUBLIC_PRESETS = [
    { id: 'pebble', name: '피블 3D', desc: '매트 세라믹 3D 조약돌 캐릭터' },
    { id: 'sprout', name: '새싹 화분 3D', desc: '성장할수록 꽃이 피는 3D 새싹' },
    { id: 'pixel',  name: '복셀 버디 3D', desc: '입체 복셀 스타일 캐릭터' },
    { id: 'custom', name: '내 캐릭터 · 3D', desc: '개인 이미지 또는 3D .glb 모델' }
  ];

  const OWNER_PRESET = {
    id: 'pebbot',
    name: '피봇 3D',
    desc: '오너 전용 자율주행 3D 로봇',
    ownerOnly: true
  };

  const ROOM_THEMES = [
    { id: 'studio',  name: '웜 캔버스',     desc: '따뜻한 페이퍼 톤 기본 공간', minLevel: 1, swatch: '#F5F2EB' },
    { id: 'sunroom', name: '창가 햇살',     desc: '오후 햇빛이 스며드는 창가',   minLevel: 1, swatch: '#F7EFE2' },
    { id: 'desk',    name: '작업실 데스크', desc: '우드 선반과 작업등 분위기',   minLevel: 2, swatch: '#ECE4D8' },
    { id: 'night',   name: '고요한 서재',   desc: '차분한 다크 세라믹 스튜디오', minLevel: 3, swatch: '#232730' }
  ];

  const ROOM_PROPS = [
    { id: 'rug',    name: '라운드 러그',   minLevel: 1, unlockHint: '기본 제공' },
    { id: 'lamp',   name: '아치 스탠드',   minLevel: 1, unlockHint: '기본 제공' },
    { id: 'plant',  name: '세라믹 화분',   minLevel: 1, unlockHint: '기본 제공' },
    { id: 'books',  name: '가계부 책더미', minLevel: 2, unlockHint: 'Lv.2 해금' },
    { id: 'frame',  name: '메모 액자',     minLevel: 2, unlockHint: 'Lv.2 해금' },
    { id: 'clock',  name: '월급 달력',     minLevel: 3, unlockHint: 'Lv.3 해금' },
    { id: 'trophy', name: '피블 트로피',   minLevel: 4, unlockHint: 'Lv.4 해금' }
  ];

  const LEVEL_META = [
    { level: 1, title: '새 출발',     nextHint: '기록 5건 · 주간 예산 1주 성공 · 목표 25% 중 하나 달성 시 Lv.2' },
    { level: 2, title: '꾸준한 리듬', nextHint: '기록 20건 · 주간 예산 2주 성공 · 목표 50% 중 하나 달성 시 Lv.3' },
    { level: 3, title: '단단한 습관', nextHint: '기록 50건 · 주간 예산 4주 성공 · 목표 100% 중 하나 달성 시 Lv.4' },
    { level: 4, title: '피블 마스터', nextHint: '모든 방 분위기와 소품이 해금되었어요' }
  ];

  const customRenderers = Object.create(null);

  function fnv1a32(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16);
  }

  function isOwnerUser(email) {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return false;
    return fnv1a32(clean) === OWNER_EMAIL_HASH;
  }

  function getCurrentUserEmail() {
    try {
      if (global.PebblFirebase && typeof global.PebblFirebase.getCurrentUser === 'function') {
        const u = global.PebblFirebase.getCurrentUser();
        return (u && u.email) ? u.email : '';
      }
    } catch (e) {}
    return '';
  }

  function syncAuthUser(user) {
    try {
      if (user && user.email && isOwnerUser(user.email)) {
        localStorage.setItem(OWNER_SESSION_KEY, '1');
      } else {
        localStorage.removeItem(OWNER_SESSION_KEY);
      }
    } catch (e) {}
  }

  function hasOwnerAccess(email) {
    if (email !== undefined) return isOwnerUser(email);
    const liveEmail = getCurrentUserEmail();
    if (liveEmail) return isOwnerUser(liveEmail);
    const authReady = !!(global.PebblFirebase && typeof global.PebblFirebase.isAuthReady === 'function' && global.PebblFirebase.isAuthReady());
    if (authReady) return false;
    try {
      return localStorage.getItem(OWNER_SESSION_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function getPresets(email) {
    const list = PUBLIC_PRESETS.slice();
    if (hasOwnerAccess(email)) {
      list.splice(3, 0, OWNER_PRESET);
    }
    return list;
  }

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }

  function clamp(num, min, max, fallback) {
    const n = Number(num);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function getConfig() {
    const base = cloneDefaults();
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return base;
      base.preset = parsed.preset || base.preset;
      base.name = typeof parsed.name === 'string' ? parsed.name : '';
      if (parsed.room && typeof parsed.room === 'object') {
        if (typeof parsed.room.theme === 'string') base.room.theme = parsed.room.theme;
        if (Array.isArray(parsed.room.props)) {
          base.room.props = parsed.room.props.filter(function (id) {
            return ROOM_PROPS.some(function (p) { return p.id === id; });
          });
        }
        if (typeof parsed.room.note === 'string') base.room.note = parsed.room.note.slice(0, 28);
      }
      if (parsed.stage && typeof parsed.stage === 'object') {
        base.stage.scale = clamp(parsed.stage.scale, 0.75, 1.35, 1);
        base.stage.offsetY = Math.round(clamp(parsed.stage.offsetY, -18, 18, 0));
        base.stage.shadowOpacity = clamp(parsed.stage.shadowOpacity, 0.3, 1.4, 1);
      }
      if (parsed.customImages && typeof parsed.customImages === 'object') {
        Object.keys(base.customImages).forEach(function (k) {
          if (typeof parsed.customImages[k] === 'string') {
            base.customImages[k] = parsed.customImages[k];
          }
        });
      }
      if (parsed.stageImages && typeof parsed.stageImages === 'object') {
        Object.keys(base.stageImages).forEach(function (k) {
          if (typeof parsed.stageImages[k] === 'string') {
            base.stageImages[k] = parsed.stageImages[k];
          }
        });
      }
      if (parsed.model3d && typeof parsed.model3d === 'object') {
        if (typeof parsed.model3d.url === 'string') base.model3d.url = parsed.model3d.url;
        if (parsed.model3d.clips && typeof parsed.model3d.clips === 'object') {
          Object.keys(base.model3d.clips).forEach(function (k) {
            if (typeof parsed.model3d.clips[k] === 'string') {
              base.model3d.clips[k] = parsed.model3d.clips[k];
            }
          });
        }
      }
    } catch (e) {}
    return base;
  }

  function saveConfig(next) {
    const merged = getConfig();
    if (next && typeof next === 'object') {
      if (typeof next.preset === 'string') merged.preset = next.preset;
      if (typeof next.name === 'string') merged.name = next.name.trim().slice(0, 20);
      if (next.room && typeof next.room === 'object') {
        if (typeof next.room.theme === 'string') merged.room.theme = next.room.theme;
        if (Array.isArray(next.room.props)) {
          merged.room.props = next.room.props.filter(function (id) {
            return ROOM_PROPS.some(function (p) { return p.id === id; });
          });
        }
        if (typeof next.room.note === 'string') merged.room.note = next.room.note.trim().slice(0, 28);
      }
      if (next.stage && typeof next.stage === 'object') {
        merged.stage.scale = clamp(next.stage.scale, 0.75, 1.35, merged.stage.scale);
        merged.stage.offsetY = Math.round(clamp(next.stage.offsetY, -18, 18, merged.stage.offsetY));
        merged.stage.shadowOpacity = clamp(next.stage.shadowOpacity, 0.3, 1.4, merged.stage.shadowOpacity);
      }
      if (next.customImages && typeof next.customImages === 'object') {
        Object.keys(merged.customImages).forEach(function (k) {
          if (typeof next.customImages[k] === 'string') {
            merged.customImages[k] = next.customImages[k];
          }
        });
      }
      if (next.stageImages && typeof next.stageImages === 'object') {
        Object.keys(merged.stageImages).forEach(function (k) {
          if (typeof next.stageImages[k] === 'string') {
            merged.stageImages[k] = next.stageImages[k];
          }
        });
      }
      if (next.model3d && typeof next.model3d === 'object') {
        if (typeof next.model3d.url === 'string') merged.model3d.url = next.model3d.url.trim();
        if (next.model3d.clips && typeof next.model3d.clips === 'object') {
          Object.keys(merged.model3d.clips).forEach(function (k) {
            if (typeof next.model3d.clips[k] === 'string') {
              merged.model3d.clips[k] = next.model3d.clips[k].trim();
            }
          });
        }
      }
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    } catch (e) {}
    return merged;
  }

  function resetConfig() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    return cloneDefaults();
  }

  function registerRenderer(type, fn) {
    if (typeof type === 'string' && typeof fn === 'function') {
      customRenderers[type] = fn;
    }
  }

  function isDarkTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function escAttr(v) {
    return String(v || '').replace(/[&"'<>]/g, function (m) {
      return ({ '&': '&amp;', '"': '&quot;', "'": '&#39;', '<': '&lt;', '>': '&gt;' })[m];
    });
  }

  function ensureModelViewerLoaded() {
    if (customElements && customElements.get && customElements.get('model-viewer')) return;
    if (modelViewerLoading) return;
    modelViewerLoading = true;
    const s = document.createElement('script');
    s.type = 'module';
    s.src = 'https://ajax.googleapis.com/ajax/libs/model-viewer/3.5.0/model-viewer.min.js';
    document.head.appendChild(s);
  }

  /* ---- Habit & Goal Growth Calculator ---- */
  function weekKeyFromDate(dateStr) {
    const parts = String(dateStr || '').split('-');
    if (parts.length !== 3) return '';
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    if (isNaN(d.getTime())) return '';
    const diff = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - diff);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function computeGrowth(appData) {
    const data = appData || {};
    const items = (data.expenses && Array.isArray(data.expenses.items)) ? data.expenses.items : [];
    const totalRecords = Number((data.expenses && data.expenses.totalRecordCount) || items.length || 0);
    const wkLimit = Math.max(1, Number(data.weeklyDebitLimit || (data.settings && data.settings.weeklyDebitLimit) || 150000));
    const totals = data.totals || {};
    const cmaGoal = Number(totals.cmaGoal || (data.settings && data.settings.cmaGoal) || 3000000);
    const cmaNow = Math.max(0, Number(totals.cmaBalance || 0));
    const goalPct = cmaGoal > 0 ? Math.min(100, Math.round((cmaNow / cmaGoal) * 100)) : 0;

    const byWeek = Object.create(null);
    items.forEach(function (it) {
      if (!it || !it.date) return;
      const wk = weekKeyFromDate(it.date);
      if (!wk) return;
      if (!byWeek[wk]) byWeek[wk] = { spent: 0, count: 0 };
      byWeek[wk].count += 1;
      const isDebit = it.isDebit || (it.recordType === 'expense' && String(it.category || '').indexOf('변동') !== -1);
      if (isDebit) byWeek[wk].spent += Math.abs(Number(it.amount || 0));
    });
    const budgetWeeks = Object.keys(byWeek).filter(function (wk) {
      return byWeek[wk].count > 0 && byWeek[wk].spent <= wkLimit;
    }).length;

    let level = 1;
    if (totalRecords >= 50 || budgetWeeks >= 4 || goalPct >= 100) level = 4;
    else if (totalRecords >= 20 || budgetWeeks >= 2 || goalPct >= 50) level = 3;
    else if (totalRecords >= 5 || budgetWeeks >= 1 || goalPct >= 25) level = 2;

    if (!data.isDemo) {
      try {
        const prev = Number(localStorage.getItem(GROWTH_HIGHWATER_KEY) || 1);
        if (prev > level && prev <= 4) level = prev;
        if (level > prev) localStorage.setItem(GROWTH_HIGHWATER_KEY, String(level));
      } catch (e) {}
    }

    let progressPct = 100;
    if (level === 1) {
      progressPct = Math.min(99, Math.round(Math.max(totalRecords / 5, budgetWeeks / 1, goalPct / 25) * 100));
    } else if (level === 2) {
      progressPct = Math.min(99, Math.round(Math.max(totalRecords / 20, budgetWeeks / 2, goalPct / 50) * 100));
    } else if (level === 3) {
      progressPct = Math.min(99, Math.round(Math.max(totalRecords / 50, budgetWeeks / 4, goalPct / 100) * 100));
    }

    const meta = LEVEL_META[level - 1] || LEVEL_META[0];
    return {
      level: level,
      title: meta.title,
      nextHint: meta.nextHint,
      progressPct: progressPct,
      totalRecords: totalRecords,
      budgetWeeks: budgetWeeks,
      goalPct: goalPct,
      paydayLabel: data.paydayCountdown ? (data.paydayCountdown.daysLeft === 0 ? 'D-DAY' : ('D-' + data.paydayCountdown.daysLeft)) : ''
    };
  }

  /* ---- Preset 1: Sculpted Matte Ceramic 3D Pebble (Evolves Lv.1 -> Lv.4) ---- */
  function renderPebble3D(stateKey, size, shadowScale, level) {
    const id = 'p3d_' + (++uidCounter);
    const dark = isDarkTheme();
    const m = STATE_META[stateKey] || STATE_META.steady;
    const lv = Math.min(4, Math.max(1, Number(level || 1)));
    const sMul = clamp(shadowScale, 0.3, 1.4, 1);

    const cLight = dark ? '#56606E' : '#FFFFFF';
    const cMid   = dark ? '#343B44' : '#F4F1EA';
    const cShade = dark ? '#1E2229' : '#D9D3C7';
    const cRim   = dark ? '#454E5A' : '#EFECE4';
    const eyeFill = dark ? '#0D1014' : '#1E1E22';
    const browColor = dark ? '#E4E4E7' : '#27272A';
    const shadowAmbient = dark ? '#000000' : '#3F3A32';
    const shadowAmbientOp = Math.min(0.85, (dark ? 0.52 : 0.16) * sMul).toFixed(2);
    const shadowContactOp = Math.min(0.92, (dark ? 0.68 : 0.24) * sMul).toFixed(2);

    let pose = '';
    let face = '';

    if (stateKey === 'happy') {
      pose = 'transform="translate(0,-2)"';
      face =
        '<ellipse cx="44" cy="79" rx="7.5" ry="4.2" fill="' + m.topMid + '" opacity="0.22" filter="url(#' + id + '_soft)"/>' +
        '<ellipse cx="96" cy="79" rx="7.5" ry="4.2" fill="' + m.topMid + '" opacity="0.22" filter="url(#' + id + '_soft)"/>' +
        '<path d="M46 69 Q54 60 62 69" stroke="' + browColor + '" stroke-width="4.2" stroke-linecap="round" fill="none"/>' +
        '<path d="M78 69 Q86 60 94 69" stroke="' + browColor + '" stroke-width="4.2" stroke-linecap="round" fill="none"/>' +
        '<path d="M59 80 Q70 91 81 80" stroke="' + browColor + '" stroke-width="3.6" stroke-linecap="round" fill="none"/>';
    } else if (stateKey === 'warn') {
      pose = 'transform="rotate(-2.5 70 72)"';
      face =
        '<line x1="47" y1="69" x2="60" y2="69" stroke="' + browColor + '" stroke-width="4.2" stroke-linecap="round"/>' +
        '<line x1="80" y1="69" x2="93" y2="69" stroke="' + browColor + '" stroke-width="4.2" stroke-linecap="round"/>' +
        '<ellipse cx="70" cy="83" rx="4.2" ry="4.8" fill="' + eyeFill + '"/>' +
        '<ellipse cx="68.8" cy="81.6" rx="1.2" ry="1.4" fill="#FFFFFF" opacity="0.5"/>';
    } else if (stateKey === 'danger') {
      pose = 'transform="translate(0,1)"';
      face =
        '<ellipse cx="53" cy="73" rx="5.2" ry="5.6" fill="' + eyeFill + '"/>' +
        '<circle cx="51.2" cy="70.8" r="1.9" fill="#FFFFFF" opacity="0.92"/>' +
        '<circle cx="55.2" cy="75.2" r="0.9" fill="#FFFFFF" opacity="0.45"/>' +
        '<ellipse cx="87" cy="73" rx="5.2" ry="5.6" fill="' + eyeFill + '"/>' +
        '<circle cx="85.2" cy="70.8" r="1.9" fill="#FFFFFF" opacity="0.92"/>' +
        '<circle cx="89.2" cy="75.2" r="0.9" fill="#FFFFFF" opacity="0.45"/>' +
        '<path d="M44 61 L60 66" stroke="' + browColor + '" stroke-width="4" stroke-linecap="round"/>' +
        '<path d="M96 61 L80 66" stroke="' + browColor + '" stroke-width="4" stroke-linecap="round"/>' +
        '<path d="M62 86 Q70 81.5 78 86" stroke="' + browColor + '" stroke-width="3.6" stroke-linecap="round" fill="none"/>';
    } else {
      face =
        '<ellipse cx="44" cy="79" rx="7" ry="3.8" fill="' + m.topMid + '" opacity="0.14" filter="url(#' + id + '_soft)"/>' +
        '<ellipse cx="96" cy="79" rx="7" ry="3.8" fill="' + m.topMid + '" opacity="0.14" filter="url(#' + id + '_soft)"/>' +
        '<ellipse cx="54" cy="71" rx="5" ry="5.5" fill="' + eyeFill + '"/>' +
        '<circle cx="52.3" cy="68.8" r="1.9" fill="#FFFFFF" opacity="0.92"/>' +
        '<ellipse cx="86" cy="71" rx="5" ry="5.5" fill="' + eyeFill + '"/>' +
        '<circle cx="84.3" cy="68.8" r="1.9" fill="#FFFFFF" opacity="0.92"/>' +
        '<path d="M61 82 Q70 88.5 79 82" stroke="' + browColor + '" stroke-width="3.5" stroke-linecap="round" fill="none"/>';
    }

    // Evolution details Lv.2 ~ Lv.4
    let evoBack = '';
    let evoTop = '';
    if (lv >= 3) {
      // Lv.3+: stacked base pebble cushion + soft side nubs
      evoBack +=
        '<ellipse cx="70" cy="109" rx="46" ry="12" fill="url(#' + id + '_body)"/>' +
        '<ellipse cx="70" cy="106" rx="34" ry="5" fill="' + shadowAmbient + '" opacity="' + (dark ? '0.45' : '0.14') + '" filter="url(#' + id + '_contactBlur)"/>';
    }
    if (lv === 2) {
      // Lv.2: fresh tiny sprout leaf beside top pebble
      evoTop +=
        '<path d="M84 19 Q95 10 99 17 Q92 24 84 19 Z" fill="#3B8E6E"/>' +
        '<path d="M84 19 Q87 7 94 9 Q91 17 84 19 Z" fill="#5CB38E"/>';
    } else if (lv === 3) {
      // Lv.3: twin stacked accent pebbles + soft leaf
      evoTop +=
        '<rect x="61" y="4" width="18" height="9" rx="4.5" fill="url(#' + id + '_body)"/>' +
        '<path d="M85 18 Q96 10 100 17 Q93 23 85 18 Z" fill="#3B8E6E"/>';
    } else if (lv >= 4) {
      // Lv.4: matte gold miniature crown + subtle sparkle gems
      evoTop +=
        '<path d="M58 14 L60 4 L66 10 L70 2 L74 10 L80 4 L82 14 Z" fill="url(#' + id + '_gold)"/>' +
        '<circle cx="70" cy="2" r="2.1" fill="#FFF7D6"/>' +
        '<circle cx="24" cy="40" r="2.2" fill="#E6C25A" opacity="0.85"/>' +
        '<circle cx="117" cy="46" r="1.8" fill="#E6C25A" opacity="0.75"/>';
    }

    const h = Math.round(size * 0.96);
    return (
      '<svg class="char-svg" viewBox="0 0 140 134" width="' + size + '" height="' + h + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<radialGradient id="' + id + '_body" cx="35%" cy="26%" r="72%" fx="30%" fy="22%">' +
            '<stop offset="0%" stop-color="' + cLight + '"/>' +
            '<stop offset="52%" stop-color="' + cMid + '"/>' +
            '<stop offset="88%" stop-color="' + cShade + '"/>' +
            '<stop offset="100%" stop-color="' + cRim + '"/>' +
          '</radialGradient>' +
          '<radialGradient id="' + id + '_crown" cx="34%" cy="26%" r="74%">' +
            '<stop offset="0%" stop-color="' + m.topLight + '"/>' +
            '<stop offset="55%" stop-color="' + m.topMid + '"/>' +
            '<stop offset="100%" stop-color="' + m.topDeep + '"/>' +
          '</radialGradient>' +
          '<linearGradient id="' + id + '_gold" x1="0%" y1="0%" x2="100%" y2="100%">' +
            '<stop offset="0%" stop-color="#FCE59B"/>' +
            '<stop offset="55%" stop-color="#DEB44A"/>' +
            '<stop offset="100%" stop-color="#A87E22"/>' +
          '</linearGradient>' +
          '<filter id="' + id + '_floorBlur" x="-40%" y="-60%" width="180%" height="240%"><feGaussianBlur stdDeviation="5.5"/></filter>' +
          '<filter id="' + id + '_contactBlur" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="2.2"/></filter>' +
          '<filter id="' + id + '_soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.8"/></filter>' +
        '</defs>' +
        '<ellipse cx="72" cy="119" rx="' + (lv >= 3 ? '46' : '41') + '" ry="8.5" fill="' + shadowAmbient + '" opacity="' + shadowAmbientOp + '" filter="url(#' + id + '_floorBlur)"/>' +
        '<ellipse cx="70" cy="117" rx="' + (lv >= 3 ? '32' : '26') + '" ry="4.5" fill="' + shadowAmbient + '" opacity="' + shadowContactOp + '" filter="url(#' + id + '_contactBlur)"/>' +
        '<ellipse cx="70" cy="117" rx="22" ry="3.8" fill="' + m.bounce + '" filter="url(#' + id + '_floorBlur)"/>' +
        '<g class="char-motion-' + stateKey + '">' +
          '<g ' + pose + '>' +
            evoBack +
            '<path d="M26 76 C26 40 43 24 70 24 C97 24 114 40 114 76 C114 101 97 113 70 113 C43 113 26 101 26 76 Z" fill="url(#' + id + '_body)"/>' +
            '<ellipse cx="52" cy="43" rx="18" ry="9" transform="rotate(-22 52 43)" fill="#FFFFFF" opacity="' + (dark ? '0.16' : '0.78') + '" filter="url(#' + id + '_soft)"/>' +
            '<ellipse cx="70" cy="28" rx="16" ry="4" fill="' + shadowAmbient + '" opacity="' + (dark ? '0.45' : '0.15') + '" filter="url(#' + id + '_contactBlur)"/>' +
            '<rect x="54" y="13" width="32" height="14" rx="7" fill="url(#' + id + '_crown)"/>' +
            '<ellipse cx="64" cy="17" rx="7" ry="2.1" fill="#FFFFFF" opacity="0.45" filter="url(#' + id + '_contactBlur)"/>' +
            evoTop +
            face +
          '</g>' +
        '</g>' +
      '</svg>'
    );
  }

  /* ---- Preset 2: Sculpted 3D Ceramic Sprout Pot (Evolves Lv.1 -> Lv.4) ---- */
  function renderSprout3D(stateKey, size, shadowScale, level) {
    const id = 's3d_' + (++uidCounter);
    const dark = isDarkTheme();
    const m = STATE_META[stateKey] || STATE_META.steady;
    const lv = Math.min(4, Math.max(1, Number(level || 1)));
    const sMul = clamp(shadowScale, 0.3, 1.4, 1);

    const potLight = dark ? '#555E6B' : '#FFFFFF';
    const potMid   = dark ? '#333A43' : '#F3EFE7';
    const potDeep  = dark ? '#1C2026' : '#D5CFC3';
    const soilCol  = dark ? '#16181D' : '#6B5D52';
    const browColor = dark ? '#E4E4E7' : '#27272A';
    const shadowAmbient = dark ? '#000000' : '#3F3A32';
    const s1 = Math.min(0.85, (dark ? 0.52 : 0.16) * sMul).toFixed(2);
    const s2 = Math.min(0.92, (dark ? 0.68 : 0.24) * sMul).toFixed(2);

    let sprout = '';
    let face = '';

    if (stateKey === 'warn') {
      sprout =
        '<path d="M70 57 Q68 38 79 31" stroke="' + m.topDeep + '" stroke-width="4.2" stroke-linecap="round" fill="none"/>' +
        '<path d="M79 31 C93 29 98 39 87 44 C79 47 76 37 79 31 Z" fill="url(#' + id + '_leaf)"/>';
      face =
        '<line x1="52" y1="80" x2="61" y2="80" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<line x1="79" y1="80" x2="88" y2="80" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<circle cx="70" cy="91" r="3.4" fill="' + browColor + '"/>';
    } else {
      const stemTop = lv >= 3 ? 20 : (lv === 2 ? 25 : 32);
      sprout =
        '<path d="M70 57 V' + stemTop + '" stroke="' + m.topDeep + '" stroke-width="4.4" stroke-linecap="round"/>' +
        '<path d="M70 42 C52 39 48 25 60 22 C68 20 70 32 70 42 Z" fill="url(#' + id + '_leaf)"/>' +
        '<path d="M70 39 C88 36 92 22 80 19 C72 17 70 29 70 39 Z" fill="url(#' + id + '_leaf)"/>';
      if (lv >= 2) {
        sprout += '<path d="M70 29 C58 21 63 10 70 15 C77 10 82 21 70 29 Z" fill="url(#' + id + '_leaf)"/>';
      }
      if (lv === 3) {
        // Flower buds
        sprout +=
          '<circle cx="53" cy="22" r="4.5" fill="#F6C8D1"/>' +
          '<circle cx="87" cy="19" r="4.5" fill="#F6C8D1"/>' +
          '<circle cx="70" cy="13" r="5" fill="#FBE1A0"/>';
      } else if (lv >= 4) {
        // Full bloom flower crown!
        sprout +=
          '<g transform="translate(70,15)">' +
            '<circle cx="0" cy="-6" r="4.6" fill="#FDE68A"/>' +
            '<circle cx="5.8" cy="-1.8" r="4.6" fill="#FDE68A"/>' +
            '<circle cx="3.6" cy="4.8" r="4.6" fill="#FDE68A"/>' +
            '<circle cx="-3.6" cy="4.8" r="4.6" fill="#FDE68A"/>' +
            '<circle cx="-5.8" cy="-1.8" r="4.6" fill="#FDE68A"/>' +
            '<circle cx="0" cy="0" r="3.6" fill="#D97706"/>' +
          '</g>' +
          '<circle cx="49" cy="24" r="3.6" fill="#F9A8B8"/>' +
          '<circle cx="91" cy="21" r="3.6" fill="#F9A8B8"/>';
      }

      if (stateKey === 'happy') {
        face =
          '<path d="M51 79 Q56 73 61 79" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round" fill="none"/>' +
          '<path d="M79 79 Q84 73 89 79" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round" fill="none"/>' +
          '<path d="M63 89 Q70 96 77 89" stroke="' + browColor + '" stroke-width="3" stroke-linecap="round" fill="none"/>';
      } else if (stateKey === 'danger') {
        face =
          '<path d="M49 74 L61 78" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
          '<path d="M91 74 L79 78" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
          '<circle cx="56" cy="83" r="3.6" fill="' + browColor + '"/><circle cx="54.8" cy="81.6" r="1.2" fill="#FFF"/>' +
          '<circle cx="84" cy="83" r="3.6" fill="' + browColor + '"/><circle cx="82.8" cy="81.6" r="1.2" fill="#FFF"/>' +
          '<path d="M63 93 Q70 89.5 77 93" stroke="' + browColor + '" stroke-width="3" stroke-linecap="round" fill="none"/>';
      } else {
        face =
          '<circle cx="56" cy="80" r="3.6" fill="' + browColor + '"/><circle cx="54.8" cy="78.6" r="1.2" fill="#FFF"/>' +
          '<circle cx="84" cy="80" r="3.6" fill="' + browColor + '"/><circle cx="82.8" cy="78.6" r="1.2" fill="#FFF"/>' +
          '<path d="M63 90 Q70 95 77 90" stroke="' + browColor + '" stroke-width="3" stroke-linecap="round" fill="none"/>';
      }
    }

    const potBand = lv >= 4
      ? '<rect x="42" y="99" width="56" height="4.5" rx="2.2" fill="#DEB44A" opacity="0.9"/>'
      : (lv >= 2 ? '<rect x="43" y="99" width="54" height="3.5" rx="1.7" fill="' + m.topMid + '" opacity="0.35"/>' : '');

    const h = Math.round(size * 0.96);
    return (
      '<svg class="char-svg" viewBox="0 0 140 134" width="' + size + '" height="' + h + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="' + id + '_pot" x1="15%" y1="10%" x2="88%" y2="85%">' +
            '<stop offset="0%" stop-color="' + potLight + '"/>' +
            '<stop offset="48%" stop-color="' + potMid + '"/>' +
            '<stop offset="100%" stop-color="' + potDeep + '"/>' +
          '</linearGradient>' +
          '<radialGradient id="' + id + '_leaf" cx="30%" cy="25%" r="75%">' +
            '<stop offset="0%" stop-color="' + m.topLight + '"/>' +
            '<stop offset="60%" stop-color="' + m.topMid + '"/>' +
            '<stop offset="100%" stop-color="' + m.topDeep + '"/>' +
          '</radialGradient>' +
          '<filter id="' + id + '_fl" x="-40%" y="-60%" width="180%" height="240%"><feGaussianBlur stdDeviation="5.2"/></filter>' +
          '<filter id="' + id + '_ct" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="2"/></filter>' +
        '</defs>' +
        '<ellipse cx="72" cy="117" rx="36" ry="8" fill="' + shadowAmbient + '" opacity="' + s1 + '" filter="url(#' + id + '_fl)"/>' +
        '<ellipse cx="70" cy="115" rx="23" ry="4.2" fill="' + shadowAmbient + '" opacity="' + s2 + '" filter="url(#' + id + '_ct)"/>' +
        '<g class="char-motion-' + stateKey + '">' +
          sprout +
          '<ellipse cx="70" cy="56" rx="32" ry="7.5" fill="' + soilCol + '"/>' +
          '<path d="M39 62 H101 L94 103 C93 108 88 112 82 112 H58 C52 112 47 108 46 103 Z" fill="url(#' + id + '_pot)"/>' +
          '<rect x="33" y="52" width="74" height="14" rx="7" fill="url(#' + id + '_pot)"/>' +
          '<ellipse cx="55" cy="57" rx="14" ry="2.5" fill="#FFFFFF" opacity="' + (dark ? '0.15' : '0.65') + '"/>' +
          potBand +
          face +
        '</g>' +
      '</svg>'
    );
  }

  /* ---- Preset 3: Sculpted 3D Voxel Buddy (Evolves Lv.1 -> Lv.4) ---- */
  function renderVoxel3D(stateKey, size, shadowScale, level) {
    const id = 'v3d_' + (++uidCounter);
    const dark = isDarkTheme();
    const m = STATE_META[stateKey] || STATE_META.steady;
    const lv = Math.min(4, Math.max(1, Number(level || 1)));
    const sMul = clamp(shadowScale, 0.3, 1.4, 1);

    const topFace   = dark ? '#4B5462' : '#FFFFFF';
    const frontFace = dark ? '#323842' : '#EFECE4';
    const sideFace  = dark ? '#1E2229' : '#D4CEC2';
    const ink       = dark ? '#F4F4F5' : '#1E1E22';
    const shadowAmbient = dark ? '#000000' : '#3F3A32';
    const s1 = Math.min(0.85, (dark ? 0.52 : 0.16) * sMul).toFixed(2);
    const s2 = Math.min(0.92, (dark ? 0.68 : 0.24) * sMul).toFixed(2);

    let face = '';
    if (stateKey === 'happy') {
      face =
        '<rect x="46" y="67" width="8" height="4" rx="1" fill="' + ink + '"/>' +
        '<rect x="74" y="67" width="8" height="4" rx="1" fill="' + ink + '"/>' +
        '<rect x="56" y="80" width="16" height="4" rx="1" fill="' + m.topMid + '"/>' +
        '<rect x="52" y="76" width="4" height="4" rx="1" fill="' + m.topMid + '"/>' +
        '<rect x="72" y="76" width="4" height="4" rx="1" fill="' + m.topMid + '"/>';
    } else if (stateKey === 'warn') {
      face =
        '<rect x="45" y="68" width="11" height="4" rx="1" fill="' + ink + '"/>' +
        '<rect x="72" y="68" width="11" height="4" rx="1" fill="' + ink + '"/>' +
        '<rect x="61" y="80" width="6" height="6" rx="1" fill="' + m.topMid + '"/>';
    } else if (stateKey === 'danger') {
      face =
        '<rect x="44" y="60" width="12" height="4" rx="1" fill="' + m.topMid + '"/>' +
        '<rect x="72" y="60" width="12" height="4" rx="1" fill="' + m.topMid + '"/>' +
        '<rect x="48" y="67" width="7" height="7" rx="1" fill="' + ink + '"/>' +
        '<rect x="73" y="67" width="7" height="7" rx="1" fill="' + ink + '"/>' +
        '<rect x="57" y="82" width="14" height="4" rx="1" fill="' + ink + '"/>';
    } else {
      face =
        '<rect x="48" y="66" width="7" height="7" rx="1" fill="' + ink + '"/>' +
        '<rect x="73" y="66" width="7" height="7" rx="1" fill="' + ink + '"/>' +
        '<rect x="57" y="80" width="14" height="4" rx="1" fill="' + m.topMid + '"/>';
    }

    let evo = '';
    if (lv >= 2) {
      // Side ear voxel pods
      evo +=
        '<rect x="23" y="62" width="9" height="18" rx="2" fill="' + sideFace + '"/>' +
        '<rect x="112" y="52" width="8" height="18" rx="2" fill="' + sideFace + '"/>';
    }
    if (lv >= 3) {
      // Top mini booster core + glow bar
      evo += '<rect x="40" y="92" width="46" height="4" rx="2" fill="' + m.topMid + '" opacity="0.55"/>';
    }
    if (lv >= 4) {
      // Pixel gold crown + orbiting mini voxel cubes
      evo +=
        '<rect x="58" y="8" width="4" height="10" fill="#DEB44A"/>' +
        '<rect x="65" y="4" width="5" height="14" fill="#FCE59B"/>' +
        '<rect x="73" y="8" width="4" height="10" fill="#DEB44A"/>' +
        '<rect x="58" y="14" width="19" height="5" rx="1" fill="#DEB44A"/>' +
        '<rect x="14" y="34" width="8" height="8" rx="1.5" fill="' + m.topLight + '" opacity="0.85"/>' +
        '<rect x="118" y="28" width="7" height="7" rx="1.5" fill="#FCE59B" opacity="0.9"/>';
    }

    const h = Math.round(size * 0.96);
    return (
      '<svg class="char-svg" viewBox="0 0 140 134" width="' + size + '" height="' + h + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<filter id="' + id + '_fl" x="-40%" y="-60%" width="180%" height="240%"><feGaussianBlur stdDeviation="5.2"/></filter>' +
          '<filter id="' + id + '_ct" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="2"/></filter>' +
        '</defs>' +
        '<ellipse cx="72" cy="117" rx="38" ry="8" fill="' + shadowAmbient + '" opacity="' + s1 + '" filter="url(#' + id + '_fl)"/>' +
        '<ellipse cx="70" cy="115" rx="25" ry="4.2" fill="' + shadowAmbient + '" opacity="' + s2 + '" filter="url(#' + id + '_ct)"/>' +
        '<g class="char-motion-' + stateKey + '">' +
          '<polygon points="32,42 50,28 112,28 94,42" fill="' + topFace + '"/>' +
          '<polygon points="94,42 112,28 112,88 94,104" fill="' + sideFace + '"/>' +
          '<rect x="32" y="42" width="62" height="62" rx="6" fill="' + frontFace + '"/>' +
          '<polygon points="56,22 66,14 88,14 78,22" fill="' + m.topLight + '"/>' +
          '<polygon points="78,22 88,14 88,26 78,34" fill="' + m.topDeep + '"/>' +
          '<rect x="56" y="22" width="22" height="12" rx="2" fill="' + m.topMid + '"/>' +
          evo +
          face +
        '</g>' +
      '</svg>'
    );
  }

  /* ---- Owner-Only Preset: PebBot 3D (Autonomous Ceramic Robot Companion, Lv.1 -> Lv.4) ---- */
  function renderPebbot3D(stateKey, size, shadowScale, level) {
    const id = 'pb3d_' + (++uidCounter);
    const dark = isDarkTheme();
    const m = STATE_META[stateKey] || STATE_META.steady;
    const lv = Math.min(4, Math.max(1, Number(level || 1)));
    const sMul = clamp(shadowScale, 0.3, 1.4, 1);

    const shellLight = dark ? '#5A6473' : '#FFFFFF';
    const shellMid   = dark ? '#373F4B' : '#F2F0EA';
    const shellDeep  = dark ? '#20252E' : '#D5D0C5';
    const podColor   = dark ? '#2A303B' : '#DFDAD0';
    const visorFill  = '#141820';
    const ledColor   = stateKey === 'danger' ? '#F87171' : (stateKey === 'warn' ? '#FBBF24' : (stateKey === 'happy' ? '#34D399' : '#5EEAD4'));
    const shadowAmbient = dark ? '#000000' : '#3F3A32';
    const s1 = Math.min(0.85, (dark ? 0.52 : 0.16) * sMul).toFixed(2);
    const s2 = Math.min(0.92, (dark ? 0.68 : 0.24) * sMul).toFixed(2);

    const liftY = lv >= 3 ? -5 : 0;

    let visorEyes = '';
    if (stateKey === 'happy') {
      visorEyes =
        '<path d="M47 64 Q54 56 61 64" stroke="' + ledColor + '" stroke-width="4" stroke-linecap="round" fill="none"/>' +
        '<path d="M79 64 Q86 56 93 64" stroke="' + ledColor + '" stroke-width="4" stroke-linecap="round" fill="none"/>' +
        '<path d="M63 72 Q70 77 77 72" stroke="' + ledColor + '" stroke-width="2.6" stroke-linecap="round" fill="none" opacity="0.85"/>';
    } else if (stateKey === 'warn') {
      visorEyes =
        '<circle cx="54" cy="63" r="5" fill="none" stroke="' + ledColor + '" stroke-width="3.2"/>' +
        '<circle cx="86" cy="63" r="5" fill="none" stroke="' + ledColor + '" stroke-width="3.2"/>' +
        '<rect x="65" y="72" width="10" height="3" rx="1.5" fill="' + ledColor + '"/>';
    } else if (stateKey === 'danger') {
      visorEyes =
        '<path d="M46 57 L62 63" stroke="' + ledColor + '" stroke-width="3.8" stroke-linecap="round"/>' +
        '<path d="M94 57 L78 63" stroke="' + ledColor + '" stroke-width="3.8" stroke-linecap="round"/>' +
        '<rect x="49" y="65" width="10" height="5" rx="2.5" fill="' + ledColor + '"/>' +
        '<rect x="81" y="65" width="10" height="5" rx="2.5" fill="' + ledColor + '"/>';
    } else {
      visorEyes =
        '<rect x="49" y="57" width="10" height="12" rx="5" fill="' + ledColor + '"/>' +
        '<rect x="81" y="57" width="10" height="12" rx="5" fill="' + ledColor + '"/>' +
        '<circle cx="52" cy="60.5" r="1.8" fill="#FFFFFF" opacity="0.8"/>' +
        '<circle cx="84" cy="60.5" r="1.8" fill="#FFFFFF" opacity="0.8"/>';
    }

    let antenna = '<line x1="70" y1="30" x2="70" y2="16" stroke="' + podColor + '" stroke-width="3.6" stroke-linecap="round"/>' +
                  '<circle cx="70" cy="14" r="4.5" fill="' + ledColor + '"/>';
    if (lv >= 3) {
      // Dual robotics antennas
      antenna =
        '<line x1="56" y1="32" x2="50" y2="16" stroke="' + podColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<circle cx="49" cy="14" r="3.8" fill="' + ledColor + '"/>' +
        '<line x1="84" y1="32" x2="90" y2="16" stroke="' + podColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<circle cx="91" cy="14" r="3.8" fill="' + ledColor + '"/>';
    }

    let evoParts = '';
    if (lv >= 2) {
      // Side sensor pods + chest core LED
      evoParts +=
        '<rect x="20" y="53" width="11" height="22" rx="5.5" fill="' + podColor + '"/>' +
        '<rect x="109" y="53" width="11" height="22" rx="5.5" fill="' + podColor + '"/>' +
        '<circle cx="70" cy="96" r="5" fill="' + visorFill + '"/>' +
        '<circle cx="70" cy="96" r="2.6" fill="' + ledColor + '"/>';
    }
    if (lv >= 3) {
      // Hovering thruster ring under body
      evoParts +=
        '<ellipse cx="70" cy="112" rx="22" ry="4.5" fill="none" stroke="' + ledColor + '" stroke-width="2.6" opacity="0.78"/>';
    }
    if (lv >= 4) {
      // Gold halo sensor + 2 autonomous orbiting mini-drones
      evoParts +=
        '<ellipse cx="70" cy="14" rx="18" ry="4.2" fill="none" stroke="#E6C25A" stroke-width="2.6"/>' +
        '<g transform="translate(14,34)">' +
          '<circle cx="6" cy="6" r="6" fill="url(#' + id + '_shell)"/>' +
          '<circle cx="6" cy="6" r="2.2" fill="' + ledColor + '"/>' +
        '</g>' +
        '<g transform="translate(114,34)">' +
          '<circle cx="6" cy="6" r="6" fill="url(#' + id + '_shell)"/>' +
          '<circle cx="6" cy="6" r="2.2" fill="#E6C25A"/>' +
        '</g>';
    }

    const h = Math.round(size * 0.96);
    return (
      '<svg class="char-svg" viewBox="0 0 140 134" width="' + size + '" height="' + h + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<radialGradient id="' + id + '_shell" cx="34%" cy="24%" r="74%">' +
            '<stop offset="0%" stop-color="' + shellLight + '"/>' +
            '<stop offset="56%" stop-color="' + shellMid + '"/>' +
            '<stop offset="100%" stop-color="' + shellDeep + '"/>' +
          '</radialGradient>' +
          '<filter id="' + id + '_fl" x="-40%" y="-60%" width="180%" height="240%"><feGaussianBlur stdDeviation="5.5"/></filter>' +
          '<filter id="' + id + '_ct" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="2.2"/></filter>' +
        '</defs>' +
        '<ellipse cx="72" cy="119" rx="38" ry="7.8" fill="' + shadowAmbient + '" opacity="' + s1 + '" filter="url(#' + id + '_fl)"/>' +
        '<ellipse cx="70" cy="117" rx="24" ry="4" fill="' + shadowAmbient + '" opacity="' + s2 + '" filter="url(#' + id + '_ct)"/>' +
        '<ellipse cx="70" cy="117" rx="18" ry="3.2" fill="' + m.bounce + '" filter="url(#' + id + '_fl)"/>' +
        '<g class="char-motion-' + stateKey + '">' +
          '<g transform="translate(0,' + liftY + ')">' +
            antenna +
            '<!-- Compact robot lower torso -->' +
            '<rect x="44" y="83" width="52" height="24" rx="12" fill="url(#' + id + '_shell)"/>' +
            '<!-- Sculpted rounded robot head -->' +
            '<rect x="28" y="30" width="84" height="58" rx="26" fill="url(#' + id + '_shell)"/>' +
            '<ellipse cx="52" cy="40" rx="16" ry="5" transform="rotate(-14 52 40)" fill="#FFFFFF" opacity="' + (dark ? '0.16' : '0.72') + '"/>' +
            '<!-- Glossy dark LED visor -->' +
            '<rect x="37" y="45" width="66" height="36" rx="16" fill="' + visorFill + '"/>' +
            '<path d="M46 50 H92" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" opacity="0.12"/>' +
            visorEyes +
            evoParts +
          '</g>' +
        '</g>' +
      '</svg>'
    );
  }

  /* ---- Render Character (Home, Room Center, or Evolution Card) ---- */
  function render(containerEl, stateKey, options) {
    if (!containerEl) return;
    const opts = options || {};
    const cfg = opts.config || getConfig();
    const state = STATE_META[stateKey] ? stateKey : 'steady';
    const baseSize = opts.size || 124;
    const stage = cfg.stage || DEFAULT_CONFIG.stage;
    const scale = opts.applyStage !== false ? clamp(stage.scale, 0.75, 1.35, 1) : 1;
    const offsetY = opts.applyStage !== false ? Math.round(clamp(stage.offsetY, -18, 18, 0)) : 0;
    const shadowOpacity = opts.applyStage !== false ? clamp(stage.shadowOpacity, 0.3, 1.4, 1) : 1;
    const size = Math.round(baseSize * scale);
    const levelNum = Math.min(4, Math.max(1, Number(opts.level || 1)));
    const levelKey = 'lv' + levelNum;
    const modelUrl = opts.previewModelUrl || (cfg.model3d && cfg.model3d.url) || '';

    // Gate owner-only preset if non-owner
    let presetId = cfg.preset || 'pebble';
    if (presetId === 'pebbot' && !opts.allowOwnerPreview && !hasOwnerAccess()) {
      presetId = 'pebble';
    }

    containerEl.setAttribute('data-character-preset', presetId);
    containerEl.setAttribute('data-character-state', state);

    const wrapOpen = offsetY ? ('<div style="transform:translateY(' + offsetY + 'px);">') : '';
    const wrapClose = offsetY ? '</div>' : '';

    // 1. Custom 3D <model-viewer> (.glb)
    if ((presetId === 'custom' || opts.previewModelUrl) && modelUrl && !opts.forceEvolutionSlot) {
      if (customRenderers.model3d && !opts.previewModelUrl) {
        customRenderers.model3d(containerEl, state, cfg, opts);
        return;
      }
      ensureModelViewerLoaded();
      const clipName = (cfg.model3d && cfg.model3d.clips && cfg.model3d.clips[state]) || '';
      const mvShadow = (0.9 * shadowOpacity).toFixed(2);
      containerEl.innerHTML =
        wrapOpen +
        '<model-viewer class="char-model-viewer" src="' + escAttr(modelUrl) + '"' +
          (clipName ? ' animation-name="' + escAttr(clipName) + '"' : '') +
          ' autoplay camera-controls disable-zoom interaction-prompt="none"' +
          ' shadow-intensity="' + mvShadow + '" shadow-softness="1" exposure="1"' +
          ' style="width:' + size + 'px;height:' + size + 'px;background:transparent;--poster-color:transparent;">' +
        '</model-viewer>' +
        wrapClose;
      return;
    }

    // 2. Custom user image (evolution slot -> state image -> default image)
    if (presetId === 'custom') {
      const stageImg = (cfg.stageImages && cfg.stageImages[levelKey]) || '';
      const stateImg = (cfg.customImages && cfg.customImages[state]) || '';
      const defaultImg = (cfg.customImages && cfg.customImages.default) || '';
      const imgSrc = opts.forceEvolutionSlot ? (stageImg || defaultImg) : (stateImg || stageImg || defaultImg);
      if (imgSrc) {
        containerEl.innerHTML =
          wrapOpen +
          '<div class="char-custom-wrap">' +
            '<img class="char-custom-img char-motion-' + state + '" src="' + escAttr(imgSrc) + '" alt="' + escAttr(cfg.name || '내 캐릭터') + '" style="width:' + size + 'px;height:' + size + 'px;">' +
            '<span class="char-floor-shadow" style="opacity:' + Math.min(1, shadowOpacity).toFixed(2) + ';" aria-hidden="true"></span>' +
          '</div>' +
          wrapClose;
        return;
      }
      containerEl.innerHTML = wrapOpen + renderPebble3D(state, size, shadowOpacity, levelNum) + wrapClose;
      return;
    }

    if (customRenderers[presetId]) {
      customRenderers[presetId](containerEl, state, cfg, opts);
      return;
    }

    if (presetId === 'pebbot') {
      containerEl.innerHTML = wrapOpen + renderPebbot3D(state, size, shadowOpacity, levelNum) + wrapClose;
      return;
    }
    if (presetId === 'sprout') {
      containerEl.innerHTML = wrapOpen + renderSprout3D(state, size, shadowOpacity, levelNum) + wrapClose;
      return;
    }
    if (presetId === 'pixel') {
      containerEl.innerHTML = wrapOpen + renderVoxel3D(state, size, shadowOpacity, levelNum) + wrapClose;
      return;
    }

    containerEl.innerHTML = wrapOpen + renderPebble3D(state, size, shadowOpacity, levelNum) + wrapClose;
  }

  /* ---- Architectural Room Diorama Stage ---- */
  function buildRoomPropsSvg(activeProps, themeId, growth, noteText) {
    const isNight = themeId === 'night' || isDarkTheme();
    const has = function (id) { return activeProps.indexOf(id) !== -1; };
    const id = 'rm_' + (++uidCounter);

    const rugMain = isNight ? '#2B313B' : '#E7E0D3';
    const rugRing = isNight ? '#39414E' : '#D7CEBE';
    const lampStem = isNight ? '#9CA3AF' : '#52525B';
    const lampHead = isNight ? '#E4E4E7' : '#27272A';
    const lampGlow = isNight ? 'rgba(253, 224, 145, 0.16)' : 'rgba(251, 191, 36, 0.18)';
    const potCol = isNight ? '#444C59' : '#E8E2D6';
    const leafCol = isNight ? '#2F7D63' : '#2E6F59';
    const leafLight = isNight ? '#49A383' : '#4C9379';
    const frameBg = isNight ? '#1E232B' : '#FAF8F3';
    const frameBorder = isNight ? '#464F5E' : '#CFC7B8';
    const frameText = isNight ? '#D4D4D8' : '#3F3F46';

    let parts = '';

    if (themeId === 'sunroom') {
      parts +=
        '<polygon points="35,0 130,0 175,180 65,180" fill="' + (isNight ? 'rgba(255,255,255,0.04)' : 'rgba(255,250,235,0.52)') + '"/>' +
        '<polygon points="150,0 215,0 250,180 185,180" fill="' + (isNight ? 'rgba(255,255,255,0.025)' : 'rgba(255,250,235,0.34)') + '"/>';
    }

    if (themeId === 'desk') {
      parts +=
        '<rect x="24" y="64" width="110" height="8" rx="4" fill="' + (isNight ? '#3C352E' : '#CBBAA2') + '"/>' +
        '<rect x="34" y="72" width="6" height="9" rx="2" fill="' + (isNight ? '#28231E' : '#A9967D') + '"/>' +
        '<rect x="118" y="72" width="6" height="9" rx="2" fill="' + (isNight ? '#28231E' : '#A9967D') + '"/>';
    }

    if (has('frame')) {
      const label = escAttr((noteText || ('목표 ' + (growth.goalPct || 0) + '%')).slice(0, 12));
      parts +=
        '<g transform="translate(132,34)">' +
          '<rect x="0" y="0" width="96" height="40" rx="8" fill="' + frameBg + '" stroke="' + frameBorder + '" stroke-width="1.8"/>' +
          '<circle cx="48" cy="0" r="2.2" fill="' + frameBorder + '"/>' +
          '<text x="48" y="24" text-anchor="middle" font-size="9.5" font-weight="700" fill="' + frameText + '" font-family="Pretendard, sans-serif">' + label + '</text>' +
        '</g>';
    }

    if (has('clock')) {
      const dLabel = escAttr((growth && growth.paydayLabel) || 'D-DAY');
      parts +=
        '<g transform="translate(274,40)">' +
          '<rect x="0" y="0" width="60" height="44" rx="8" fill="' + frameBg + '" stroke="' + frameBorder + '" stroke-width="1.8"/>' +
          '<rect x="0" y="0" width="60" height="14" rx="7" fill="' + leafCol + '"/>' +
          '<text x="30" y="10.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="#FFFFFF" font-family="Pretendard, sans-serif">PAYDAY</text>' +
          '<text x="30" y="33" text-anchor="middle" font-size="11.5" font-weight="800" fill="' + frameText + '" font-family="Pretendard, sans-serif">' + dLabel + '</text>' +
        '</g>';
    }

    if (has('rug')) {
      parts +=
        '<ellipse cx="180" cy="186" rx="106" ry="24" fill="' + rugMain + '"/>' +
        '<ellipse cx="180" cy="186" rx="94" ry="18" fill="none" stroke="' + rugRing + '" stroke-width="1.8" stroke-dasharray="5 4"/>';
    }

    if (has('lamp')) {
      parts +=
        '<g transform="translate(30,48)">' +
          '<ellipse cx="32" cy="130" rx="18" ry="4.5" fill="' + (isNight ? '#000' : '#4B453C') + '" opacity="0.2"/>' +
          '<polygon points="34,34 86,138 2,138" fill="' + lampGlow + '"/>' +
          '<ellipse cx="14" cy="129" rx="13" ry="4" fill="' + lampHead + '"/>' +
          '<path d="M14 128 V32 Q14 10 34 10 Q46 10 46 22" fill="none" stroke="' + lampStem + '" stroke-width="3.2" stroke-linecap="round"/>' +
          '<path d="M32 22 H60 L54 36 H38 Z" fill="' + lampHead + '"/>' +
          '<ellipse cx="46" cy="36" rx="8" ry="2.6" fill="#FDE68A" opacity="0.9"/>' +
        '</g>';
    }

    if (has('plant')) {
      parts +=
        '<g transform="translate(274,98)">' +
          '<ellipse cx="28" cy="84" rx="22" ry="5" fill="' + (isNight ? '#000' : '#4B453C') + '" opacity="0.22"/>' +
          '<path d="M28 52 Q20 26 8 24 Q14 44 28 52 Z" fill="' + leafCol + '"/>' +
          '<path d="M28 52 Q36 22 48 20 Q44 42 28 52 Z" fill="' + leafLight + '"/>' +
          '<path d="M28 50 Q28 14 28 8 Q39 22 28 50 Z" fill="' + leafCol + '"/>' +
          '<path d="M12 52 H44 L39 81 C38 84 35 86 32 86 H24 C21 86 18 84 17 81 Z" fill="' + potCol + '"/>' +
          '<rect x="9" y="48" width="38" height="7" rx="3.5" fill="' + potCol + '"/>' +
        '</g>';
    }

    if (has('books')) {
      parts +=
        '<g transform="translate(68,154)">' +
          '<ellipse cx="22" cy="32" rx="22" ry="4.5" fill="' + (isNight ? '#000' : '#4B453C') + '" opacity="0.2"/>' +
          '<rect x="2" y="21" width="40" height="10" rx="3" fill="' + (isNight ? '#374151' : '#D6CFC1') + '"/>' +
          '<rect x="6" y="12" width="34" height="9" rx="3" fill="' + leafCol + '"/>' +
          '<rect x="14" y="1" width="14" height="11" rx="3" fill="' + (isNight ? '#E4E4E7' : '#FAF8F3') + '"/>' +
          '<path d="M28 4 Q33 4 33 7.5 Q33 10.5 28 10.5" fill="none" stroke="' + (isNight ? '#E4E4E7' : '#D4CEC2') + '" stroke-width="2"/>' +
        '</g>';
    }

    if (has('trophy')) {
      parts +=
        '<g transform="translate(248,144)">' +
          '<ellipse cx="16" cy="42" rx="14" ry="3.5" fill="' + (isNight ? '#000' : '#4B453C') + '" opacity="0.22"/>' +
          '<rect x="7" y="34" width="18" height="7" rx="2.5" fill="' + (isNight ? '#3F4756' : '#C9C0B1') + '"/>' +
          '<rect x="13" y="25" width="6" height="10" fill="#D4AF37"/>' +
          '<path d="M6 10 H26 L23 23 C22 26 19 27 16 27 C13 27 10 26 9 23 Z" fill="#E6C25A"/>' +
          '<circle cx="16" cy="17" r="3" fill="#FFF7D6" opacity="0.85"/>' +
        '</g>';
    }

    return (
      '<svg class="room-diorama-svg" viewBox="0 0 360 220" preserveAspectRatio="xMidYMax slice" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="' + id + '_floor" x1="0%" y1="0%" x2="0%" y2="100%">' +
            '<stop offset="0%" stop-color="' + (isNight ? '#1B1F27' : '#EAE4D8') + '"/>' +
            '<stop offset="100%" stop-color="' + (isNight ? '#14171D' : '#DFD8CA') + '"/>' +
          '</linearGradient>' +
        '</defs>' +
        '<rect x="0" y="148" width="360" height="72" fill="url(#' + id + '_floor)"/>' +
        '<line x1="0" y1="148" x2="360" y2="148" stroke="' + (isNight ? 'rgba(255,255,255,0.06)' : 'rgba(63,58,50,0.08)') + '" stroke-width="1"/>' +
        parts +
      '</svg>'
    );
  }

  function renderRoomStage(stageEl, stateKey, growth, options) {
    if (!stageEl) return;
    const opts = options || {};
    const cfg = opts.config || getConfig();
    const g = growth || { level: 1, title: '새 출발', goalPct: 0, paydayLabel: '' };
    const displayLevel = opts.previewLevel ? Math.min(4, Math.max(1, Number(opts.previewLevel))) : g.level;
    const themeId = (cfg.room && cfg.room.theme) || 'studio';
    const rawProps = (cfg.room && Array.isArray(cfg.room.props)) ? cfg.room.props : [];
    const unlockedProps = rawProps.filter(function (pid) {
      const meta = ROOM_PROPS.find(function (p) { return p.id === pid; });
      return meta && g.level >= meta.minLevel;
    });

    stageEl.setAttribute('data-room-theme', themeId);
    const bgLayer = stageEl.querySelector('.room-bg-layer');
    const charLayer = stageEl.querySelector('.room-char-layer');
    if (bgLayer) {
      bgLayer.innerHTML = buildRoomPropsSvg(unlockedProps, themeId, g, cfg.room && cfg.room.note);
    }
    if (charLayer) {
      render(charLayer, stateKey, {
        size: opts.size || 138,
        config: cfg,
        level: displayLevel,
        previewModelUrl: opts.previewModelUrl || ''
      });
    }
  }

  const api = {
    PRESETS: PUBLIC_PRESETS,
    getPresets: getPresets,
    isOwnerUser: isOwnerUser,
    syncAuthUser: syncAuthUser,
    STATE_META: STATE_META,
    ROOM_THEMES: ROOM_THEMES,
    ROOM_PROPS: ROOM_PROPS,
    LEVEL_META: LEVEL_META,
    getConfig: getConfig,
    saveConfig: saveConfig,
    resetConfig: resetConfig,
    computeGrowth: computeGrowth,
    registerRenderer: registerRenderer,
    render: render,
    renderRoomStage: renderRoomStage
  };
  global.PebblCharacter = api;
  global.ChagokCharacter = api;
})(window);
