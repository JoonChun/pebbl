/**
 * pebbl (피블) 3D-Styled Financial-State Character Engine
 *
 * Renders a frameless, borderless 3D-shaded companion directly on the open canvas
 * with soft ambient + contact floor shadows and reacts to 4 financial states:
 *   - 'happy'  : 부채 제로 순항
 *   - 'steady' : 안정 순항 중
 *   - 'warn'   : 주간 한도 초과
 *   - 'danger' : 집중 상환 중
 *
 * Future personal 3D modeling (.glb / Spline / Three.js):
 *   - Setting a .glb URL automatically mounts a transparent <model-viewer> stage
 *     with soft floor shadows and state animation-name binding.
 *   - Or register a custom renderer:
 *     window.PebblCharacter.registerRenderer('model3d', function (el, state, cfg) { ... });
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'pebbl_character_config_v1';
  const LEGACY_STORAGE_KEY = 'chagok_character_config_v1';
  let uidCounter = 0;
  let modelViewerLoading = false;

  const DEFAULT_CONFIG = {
    preset: 'pebble', // 'pebble' | 'sprout' | 'pixel' | 'custom'
    name: '',
    customImages: {
      default: '',
      happy: '',
      steady: '',
      warn: '',
      danger: ''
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
      label: '부채 제로 순항',
      topLight: '#6EE7B7', topMid: '#10B981', topDeep: '#047857',
      bounce: 'rgba(16, 185, 129, 0.22)'
    },
    steady: {
      label: '안정 순항 중',
      topLight: '#5EEAD4', topMid: '#0F766E', topDeep: '#115E59',
      bounce: 'rgba(15, 118, 110, 0.18)'
    },
    warn: {
      label: '주간 한도 초과',
      topLight: '#FDE68A', topMid: '#D97706', topDeep: '#92400E',
      bounce: 'rgba(217, 119, 6, 0.20)'
    },
    danger: {
      label: '집중 상환 중',
      topLight: '#FCA5A5', topMid: '#DC2626', topDeep: '#991B1B',
      bounce: 'rgba(220, 38, 38, 0.18)'
    }
  };

  const PRESETS = [
    { id: 'pebble', name: '피블 3D', desc: '매트 세라믹 3D 조약돌 캐릭터' },
    { id: 'sprout', name: '새싹 화분 3D', desc: '재정 상태에 따라 자라는 3D 새싹' },
    { id: 'pixel',  name: '복셀 버디 3D', desc: '입체 복셀 스타일 캐릭터' },
    { id: 'custom', name: '내 캐릭터 · 3D', desc: '개인 이미지 또는 3D .glb 모델' }
  ];

  const customRenderers = Object.create(null);

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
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
      if (parsed.customImages && typeof parsed.customImages === 'object') {
        Object.keys(base.customImages).forEach(function (k) {
          if (typeof parsed.customImages[k] === 'string') {
            base.customImages[k] = parsed.customImages[k];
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
      if (next.customImages && typeof next.customImages === 'object') {
        Object.keys(merged.customImages).forEach(function (k) {
          if (typeof next.customImages[k] === 'string') {
            merged.customImages[k] = next.customImages[k];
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

  /* ---- Preset 1: Sculpted Matte Ceramic 3D Pebble (Zero 2D outline!) ---- */
  function renderPebble3D(stateKey, size) {
    const id = 'p3d_' + (++uidCounter);
    const dark = isDarkTheme();
    const m = STATE_META[stateKey] || STATE_META.steady;

    const cLight = dark ? '#56606E' : '#FFFFFF';
    const cMid   = dark ? '#343B44' : '#F4F1EA';
    const cShade = dark ? '#1E2229' : '#D9D3C7';
    const cRim   = dark ? '#454E5A' : '#EFECE4';
    const eyeFill = dark ? '#0D1014' : '#1E1E22';
    const browColor = dark ? '#E4E4E7' : '#27272A';
    const shadowAmbient = dark ? '#000000' : '#3F3A32';
    const shadowAmbientOp = dark ? '0.52' : '0.16';
    const shadowContactOp = dark ? '0.68' : '0.24';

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
          '<filter id="' + id + '_floorBlur" x="-40%" y="-60%" width="180%" height="240%">' +
            '<feGaussianBlur stdDeviation="5.5"/>' +
          '</filter>' +
          '<filter id="' + id + '_contactBlur" x="-30%" y="-60%" width="160%" height="220%">' +
            '<feGaussianBlur stdDeviation="2.2"/>' +
          '</filter>' +
          '<filter id="' + id + '_soft" x="-50%" y="-50%" width="200%" height="200%">' +
            '<feGaussianBlur stdDeviation="2.8"/>' +
          '</filter>' +
        '</defs>' +
        '<!-- Grounded 3D Studio Floor Shadows on Open Canvas -->' +
        '<ellipse cx="72" cy="117" rx="41" ry="8.5" fill="' + shadowAmbient + '" opacity="' + shadowAmbientOp + '" filter="url(#' + id + '_floorBlur)"/>' +
        '<ellipse cx="70" cy="115" rx="26" ry="4.5" fill="' + shadowAmbient + '" opacity="' + shadowContactOp + '" filter="url(#' + id + '_contactBlur)"/>' +
        '<ellipse cx="70" cy="115" rx="22" ry="3.8" fill="' + m.bounce + '" filter="url(#' + id + '_floorBlur)"/>' +
        '<!-- 3D Sculpted Clay Figure -->' +
        '<g class="char-motion-' + stateKey + '">' +
          '<g ' + pose + '>' +
            '<!-- Main sculpted pebble body (zero flat 2D stroke) -->' +
            '<path d="M26 76 C26 40 43 24 70 24 C97 24 114 40 114 76 C114 101 97 113 70 113 C43 113 26 101 26 76 Z" fill="url(#' + id + '_body)"/>' +
            '<!-- Soft upper-left studio specular sheen -->' +
            '<ellipse cx="52" cy="43" rx="18" ry="9" transform="rotate(-22 52 43)" fill="#FFFFFF" opacity="' + (dark ? '0.16' : '0.78') + '" filter="url(#' + id + '_soft)"/>' +
            '<!-- Subtle contact shadow cast by top stacked pebble onto head -->' +
            '<ellipse cx="70" cy="28" rx="16" ry="4" fill="' + shadowAmbient + '" opacity="' + (dark ? '0.45' : '0.15') + '" filter="url(#' + id + '_contactBlur)"/>' +
            '<!-- Top 3D state pebble -->' +
            '<rect x="54" y="12" width="32" height="15" rx="7.5" fill="url(#' + id + '_crown)"/>' +
            '<ellipse cx="64" cy="16.2" rx="7" ry="2.2" fill="#FFFFFF" opacity="0.45" filter="url(#' + id + '_contactBlur)"/>' +
            face +
          '</g>' +
        '</g>' +
      '</svg>'
    );
  }

  /* ---- Preset 2: Sculpted 3D Ceramic Sprout Pot (Zero 2D outline!) ---- */
  function renderSprout3D(stateKey, size) {
    const id = 's3d_' + (++uidCounter);
    const dark = isDarkTheme();
    const m = STATE_META[stateKey] || STATE_META.steady;

    const potLight = dark ? '#555E6B' : '#FFFFFF';
    const potMid   = dark ? '#333A43' : '#F3EFE7';
    const potDeep  = dark ? '#1C2026' : '#D5CFC3';
    const soilCol  = dark ? '#16181D' : '#6B5D52';
    const browColor = dark ? '#E4E4E7' : '#27272A';
    const shadowAmbient = dark ? '#000000' : '#3F3A32';

    let sprout = '';
    let face = '';

    if (stateKey === 'happy') {
      sprout =
        '<path d="M70 57 V28" stroke="' + m.topDeep + '" stroke-width="4.5" stroke-linecap="round"/>' +
        '<path d="M70 40 C50 36 44 20 59 17 C68 15 70 30 70 40 Z" fill="url(#' + id + '_leaf)"/>' +
        '<path d="M70 35 C90 31 96 15 81 12 C72 10 70 25 70 35 Z" fill="url(#' + id + '_leaf)"/>';
      face =
        '<path d="M51 79 Q56 73 61 79" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round" fill="none"/>' +
        '<path d="M79 79 Q84 73 89 79" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round" fill="none"/>' +
        '<path d="M63 89 Q70 96 77 89" stroke="' + browColor + '" stroke-width="3" stroke-linecap="round" fill="none"/>';
    } else if (stateKey === 'warn') {
      sprout =
        '<path d="M70 57 Q68 38 79 31" stroke="' + m.topDeep + '" stroke-width="4.2" stroke-linecap="round" fill="none"/>' +
        '<path d="M79 31 C93 29 98 39 87 44 C79 47 76 37 79 31 Z" fill="url(#' + id + '_leaf)"/>';
      face =
        '<line x1="52" y1="80" x2="61" y2="80" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<line x1="79" y1="80" x2="88" y2="80" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<circle cx="70" cy="91" r="3.4" fill="' + browColor + '"/>';
    } else if (stateKey === 'danger') {
      sprout =
        '<path d="M70 57 V34" stroke="' + m.topDeep + '" stroke-width="4.5" stroke-linecap="round"/>' +
        '<path d="M70 37 C58 31 58 19 70 22 C82 19 82 31 70 37 Z" fill="url(#' + id + '_leaf)"/>';
      face =
        '<path d="M49 74 L61 78" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<path d="M91 74 L79 78" stroke="' + browColor + '" stroke-width="3.2" stroke-linecap="round"/>' +
        '<circle cx="56" cy="83" r="3.6" fill="' + browColor + '"/><circle cx="54.8" cy="81.6" r="1.2" fill="#FFF"/>' +
        '<circle cx="84" cy="83" r="3.6" fill="' + browColor + '"/><circle cx="82.8" cy="81.6" r="1.2" fill="#FFF"/>' +
        '<path d="M63 93 Q70 89.5 77 93" stroke="' + browColor + '" stroke-width="3" stroke-linecap="round" fill="none"/>';
    } else {
      sprout =
        '<path d="M70 57 V32" stroke="' + m.topDeep + '" stroke-width="4.2" stroke-linecap="round"/>' +
        '<path d="M70 41 C54 38 51 24 62 22 C69 21 70 32 70 41 Z" fill="url(#' + id + '_leaf)"/>' +
        '<path d="M70 38 C86 35 89 21 78 19 C71 18 70 29 70 38 Z" fill="url(#' + id + '_leaf)"/>';
      face =
        '<circle cx="56" cy="80" r="3.6" fill="' + browColor + '"/><circle cx="54.8" cy="78.6" r="1.2" fill="#FFF"/>' +
        '<circle cx="84" cy="80" r="3.6" fill="' + browColor + '"/><circle cx="82.8" cy="78.6" r="1.2" fill="#FFF"/>' +
        '<path d="M63 90 Q70 95 77 90" stroke="' + browColor + '" stroke-width="3" stroke-linecap="round" fill="none"/>';
    }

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
        '<ellipse cx="72" cy="117" rx="36" ry="8" fill="' + shadowAmbient + '" opacity="' + (dark ? '0.52' : '0.16') + '" filter="url(#' + id + '_fl)"/>' +
        '<ellipse cx="70" cy="115" rx="23" ry="4.2" fill="' + shadowAmbient + '" opacity="' + (dark ? '0.68' : '0.24') + '" filter="url(#' + id + '_ct)"/>' +
        '<g class="char-motion-' + stateKey + '">' +
          sprout +
          '<ellipse cx="70" cy="56" rx="32" ry="7.5" fill="' + soilCol + '"/>' +
          '<path d="M39 62 H101 L94 103 C93 108 88 112 82 112 H58 C52 112 47 108 46 103 Z" fill="url(#' + id + '_pot)"/>' +
          '<rect x="33" y="52" width="74" height="14" rx="7" fill="url(#' + id + '_pot)"/>' +
          '<ellipse cx="55" cy="57" rx="14" ry="2.5" fill="#FFFFFF" opacity="' + (dark ? '0.15' : '0.65') + '"/>' +
          face +
        '</g>' +
      '</svg>'
    );
  }

  /* ---- Preset 3: Sculpted 3D Voxel Buddy (Extruded Isometric Depth, Zero 2D outline!) ---- */
  function renderVoxel3D(stateKey, size) {
    const id = 'v3d_' + (++uidCounter);
    const dark = isDarkTheme();
    const m = STATE_META[stateKey] || STATE_META.steady;

    const topFace   = dark ? '#4B5462' : '#FFFFFF';
    const frontFace = dark ? '#323842' : '#EFECE4';
    const sideFace  = dark ? '#1E2229' : '#D4CEC2';
    const ink       = dark ? '#F4F4F5' : '#1E1E22';
    const shadowAmbient = dark ? '#000000' : '#3F3A32';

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

    const h = Math.round(size * 0.96);
    return (
      '<svg class="char-svg" viewBox="0 0 140 134" width="' + size + '" height="' + h + '" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<filter id="' + id + '_fl" x="-40%" y="-60%" width="180%" height="240%"><feGaussianBlur stdDeviation="5.2"/></filter>' +
          '<filter id="' + id + '_ct" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="2"/></filter>' +
        '</defs>' +
        '<ellipse cx="72" cy="117" rx="38" ry="8" fill="' + shadowAmbient + '" opacity="' + (dark ? '0.52' : '0.16') + '" filter="url(#' + id + '_fl)"/>' +
        '<ellipse cx="70" cy="115" rx="25" ry="4.2" fill="' + shadowAmbient + '" opacity="' + (dark ? '0.68' : '0.24') + '" filter="url(#' + id + '_ct)"/>' +
        '<g class="char-motion-' + stateKey + '">' +
          '<!-- Extruded 3D Voxel Block -->' +
          '<polygon points="32,42 50,28 112,28 94,42" fill="' + topFace + '"/>' +
          '<polygon points="94,42 112,28 112,88 94,104" fill="' + sideFace + '"/>' +
          '<rect x="32" y="42" width="62" height="62" rx="6" fill="' + frontFace + '"/>' +
          '<!-- Top 3D Accent Voxel -->' +
          '<polygon points="56,22 66,14 88,14 78,22" fill="' + m.topLight + '"/>' +
          '<polygon points="78,22 88,14 88,26 78,34" fill="' + m.topDeep + '"/>' +
          '<rect x="56" y="22" width="22" height="12" rx="2" fill="' + m.topMid + '"/>' +
          face +
        '</g>' +
      '</svg>'
    );
  }

  function render(containerEl, stateKey, options) {
    if (!containerEl) return;
    const opts = options || {};
    const cfg = opts.config || getConfig();
    const state = STATE_META[stateKey] ? stateKey : 'steady';
    const size = opts.size || 124;

    containerEl.setAttribute('data-character-preset', cfg.preset);
    containerEl.setAttribute('data-character-state', state);

    // 1. Custom registered 3D renderer hook
    if (cfg.preset === 'custom' && cfg.model3d && cfg.model3d.url) {
      if (customRenderers.model3d) {
        customRenderers.model3d(containerEl, state, cfg, opts);
        return;
      }
      // Built-in frameless <model-viewer> support for personal .glb models
      ensureModelViewerLoaded();
      const clipName = (cfg.model3d.clips && cfg.model3d.clips[state]) || '';
      containerEl.innerHTML =
        '<model-viewer class="char-model-viewer" src="' + escAttr(cfg.model3d.url) + '"' +
          (clipName ? ' animation-name="' + escAttr(clipName) + '"' : '') +
          ' autoplay camera-controls disable-zoom interaction-prompt="none"' +
          ' shadow-intensity="0.9" shadow-softness="1" exposure="1"' +
          ' style="width:' + size + 'px;height:' + size + 'px;background:transparent;--poster-color:transparent;">' +
        '</model-viewer>';
      return;
    }

    // 2. Custom user image with realistic 3D floor shadow
    if (cfg.preset === 'custom') {
      const imgSrc = (cfg.customImages && (cfg.customImages[state] || cfg.customImages.default)) || '';
      if (imgSrc) {
        containerEl.innerHTML =
          '<div class="char-custom-wrap">' +
            '<img class="char-custom-img char-motion-' + state + '" src="' + escAttr(imgSrc) + '" alt="' + escAttr(cfg.name || '내 캐릭터') + '" style="width:' + size + 'px;height:' + size + 'px;">' +
            '<span class="char-floor-shadow" aria-hidden="true"></span>' +
          '</div>';
        return;
      }
      containerEl.innerHTML = renderPebble3D(state, size);
      return;
    }

    if (customRenderers[cfg.preset]) {
      customRenderers[cfg.preset](containerEl, state, cfg, opts);
      return;
    }

    if (cfg.preset === 'sprout') {
      containerEl.innerHTML = renderSprout3D(state, size);
      return;
    }
    if (cfg.preset === 'pixel') {
      containerEl.innerHTML = renderVoxel3D(state, size);
      return;
    }

    containerEl.innerHTML = renderPebble3D(state, size);
  }

  const api = {
    PRESETS: PRESETS,
    STATE_META: STATE_META,
    getConfig: getConfig,
    saveConfig: saveConfig,
    resetConfig: resetConfig,
    registerRenderer: registerRenderer,
    render: render
  };
  global.PebblCharacter = api;
  global.ChagokCharacter = api;
})(window);
