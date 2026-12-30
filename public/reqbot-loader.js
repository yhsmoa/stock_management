// ============================================================
// 개선 요청 챗봇 — 사이트 쪽 띄우개 (버튼 + 채팅창 틀)
//
// 원본은 request-chatbot 저장소의 embed/reqbot-loader.js 이고, 세 사이트에 같은 파일을 복사해 둔다.
// 고칠 때는 원본을 고친 뒤 세 사이트에 다시 복사한다.
//
// 채팅창 자체는 챗봇 서버의 화면을 iframe 으로 띄운다 — 그 화면은 이 사이트의 쿠키 · 저장값 ·
// 화면 내용에 접근할 수 없다. 이 파일이 넘겨주는 것은 서명된 토큰, 현재 주소, 그리고 화면의 "이름표"
// (제목 · 탭 · 버튼 이름 · 표 머리글 · 입력칸 이름)뿐이다. 표 안의 값과 입력칸에 적힌 값은 넘기지 않는다.
//
// 쓰는 법:
//   ReqBot.init({
//     tokenUrl: '/api/reqbot/token',          // 이 사이트 서버의 토큰 주소 (로그인한 사람만 받는다)
//     lang:     function () { return 'ko' },  // 화면 언어 ('ko' | 'zh')
//     hidden:   function (path) { return false },  // 버튼을 숨길 화면
//     bottom:   function (path) { return 20 },     // 버튼의 기본 높이(px, 화면 아래에서)
//   });
//   ReqBot.update();     // 화면 주소나 언어가 바뀌었을 때 (새로고침 없이 화면이 바뀌는 사이트)
//   ReqBot.shutdown();   // 로그아웃했을 때 — 버튼과 채팅창을 치운다. 다시 로그인하면 init 을 또 부른다.
// ============================================================
(function () {
  'use strict';
  if (window.ReqBot) return;

  // ── 고정값 ──
  var BUTTON_SIZE = 44;
  var EDGE_GAP = 20;
  var BUTTON_Z = 990;          // 사이트의 모달 · 서랍(999~)보다 아래 — 그것들이 열리면 버튼은 가려진다
  var PANEL_Z = 2147483000;    // 채팅창은 이용자가 직접 연 것이라 가장 위
  var NARROW_WIDTH = 600;      // 이보다 좁으면 채팅창을 화면 가득
  var DRAG_THRESHOLD = 5;      // 이만큼 움직여야 끌기로 본다 (그 전에는 누르기)
  var TOKEN_FRESH_MS = 10 * 60 * 1000;
  var KEY_CLIENT = 'reqbot_client_id';
  var KEY_POS = 'reqbot_button_pos';
  var KEY_OPEN = 'reqbot_open';
  var LABEL = { ko: '개선 요청', zh: '改进请求' };

  var options = null;
  var session = null;   // { url, origin, site, token, fetchedAt }
  var button = null;
  var panel = null;
  var frame = null;
  var frameLang = null;
  var isOpen = false;

  // ── 저장값 (막혀 있어도 동작은 계속한다) ──
  function read(storage, key) {
    try { return storage.getItem(key); } catch (e) { return null; }
  }
  function write(storage, key, value) {
    try { if (value === null) storage.removeItem(key); else storage.setItem(key, value); } catch (e) { /* 저장 불가 — 무시 */ }
  }

  function clientId() {
    var id = read(localStorage, KEY_CLIENT);
    if (id && /^[A-Za-z0-9-]{8,64}$/.test(id)) return id;
    id = window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    write(localStorage, KEY_CLIENT, id);
    return id;
  }

  function currentLang() {
    var lang = options.lang ? options.lang() : 'ko';
    return lang === 'zh' ? 'zh' : 'ko';
  }

  // ── 화면의 이름표 ──
  //   챗봇이 "지금 화면에 무엇이 있는지" 알 수 있게 이름만 모은다 (설명서에 빠진 항목을 메운다).
  //   값은 모으지 않는다: 표의 칸(td) · 입력칸에 적힌 값은 읽지 않고, 숫자가 길게 이어진 글(주문번호 · 전화번호 ·
  //   바코드)이나 @ 가 든 글, 긴 글은 버린다.
  var SCREEN_PARTS = [
    { key: 'headings', selector: 'h1,h2,h3,[role="heading"]', max: 15 },
    { key: 'tabs', selector: '[role="tab"],[aria-selected]', max: 30 },
    { key: 'columns', selector: 'th,[role="columnheader"]', max: 80 },
    { key: 'buttons', selector: 'button,[role="button"],input[type="button"],input[type="submit"]', max: 80 },
    { key: 'fields', selector: 'label,input[placeholder],textarea[placeholder]', max: 40 },
  ];
  var LABEL_MAX_CHARS = 30;
  var LOOKS_LIKE_DATA = /\d{5,}|@/;

  function labelOf(el) {
    var text = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
      ? (el.getAttribute('placeholder') || (el.type === 'button' || el.type === 'submit' ? el.value : ''))
      : (el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '');
    text = String(text).replace(/\s+/g, ' ').trim();
    if (!text || text.length > LABEL_MAX_CHARS || LOOKS_LIKE_DATA.test(text)) return '';
    return text;
  }

  function collectScreen() {
    var screen = {};
    try {
      SCREEN_PARTS.forEach(function (part) {
        var seen = {};
        var list = [];
        var nodes = document.querySelectorAll(part.selector);
        for (var i = 0; i < nodes.length && list.length < part.max; i++) {
          var el = nodes[i];
          if (el === button || (panel && panel.contains(el))) continue;   // 챗봇 자신의 버튼
          if (!el.getClientRects().length) continue;                       // 화면에 안 보이는 것
          var text = labelOf(el);
          if (!text || seen[text]) continue;
          seen[text] = true;
          list.push(text);
        }
        if (list.length) screen[part.key] = list;
      });
    } catch (e) { /* 화면을 읽지 못해도 대화는 된다 */ }
    return screen;
  }

  function currentPage() {
    return { path: location.pathname, title: document.title, screen: collectScreen() };
  }

  // ── 토큰 ──
  function fetchSession() {
    return fetch(options.tokenUrl, { credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (!data || !data.url || !data.token || !data.site) return null;
        return { url: String(data.url).replace(/\/+$/, ''), origin: new URL(data.url).origin, site: data.site, token: data.token, fetchedAt: Date.now() };
      })
      .catch(function () { return null; });
  }

  function freshSession() {
    if (session && Date.now() - session.fetchedAt < TOKEN_FRESH_MS) return Promise.resolve(session);
    return fetchSession().then(function (next) {
      if (next) session = next;
      return next;
    });
  }

  function toFrame(message) {
    if (frame && frame.contentWindow && session) frame.contentWindow.postMessage(message, session.origin);
  }

  // ── 스타일 ──
  function addStyle() {
    var style = document.createElement('style');
    style.textContent =
      '.reqbot-button{position:fixed;width:' + BUTTON_SIZE + 'px;height:' + BUTTON_SIZE + 'px;border-radius:50%;border:0;padding:0;' +
      'background:#2f6fed;color:#fff;cursor:pointer;z-index:' + BUTTON_Z + ';box-shadow:0 2px 10px rgba(0,0,0,.25);' +
      'display:flex;align-items:center;justify-content:center;touch-action:none;user-select:none;-webkit-user-select:none;opacity:.92}' +
      '.reqbot-button:hover{opacity:1}' +
      '.reqbot-button svg{width:22px;height:22px;pointer-events:none}' +
      '.reqbot-panel{position:fixed;right:' + EDGE_GAP + 'px;bottom:' + EDGE_GAP + 'px;width:380px;height:600px;max-width:calc(100vw - 24px);max-height:calc(100vh - 40px);' +
      'max-height:calc(100dvh - 40px);z-index:' + PANEL_Z + ';background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,.28);display:none}' +
      '.reqbot-panel.reqbot-open{display:block}' +
      '.reqbot-panel iframe{width:100%;height:100%;border:0;display:block}' +
      '@media (max-width:' + NARROW_WIDTH + 'px){.reqbot-panel{left:0;top:0;right:0;bottom:0;width:100%;height:100%;max-width:none;max-height:none;border-radius:0}}' +
      '@media print{.reqbot-button,.reqbot-panel{display:none!important}}';
    document.head.appendChild(style);
  }

  // ── 버튼 위치 ──
  // 이용자가 끌어 옮긴 자리는 기억한다. 옮긴 적이 없으면 화면별 기본 자리를 쓴다.
  function placeButton() {
    var saved = null;
    try { saved = JSON.parse(read(localStorage, KEY_POS)); } catch (e) { saved = null; }
    var right = EDGE_GAP;
    var bottom = options.bottom ? options.bottom(location.pathname) : EDGE_GAP;
    if (saved && typeof saved.right === 'number' && typeof saved.bottom === 'number') {
      right = saved.right;
      bottom = saved.bottom;
    }
    // 창 크기가 바뀌어도 화면 밖으로 나가지 않게
    right = Math.max(4, Math.min(right, window.innerWidth - BUTTON_SIZE - 4));
    bottom = Math.max(4, Math.min(bottom, window.innerHeight - BUTTON_SIZE - 4));
    button.style.right = right + 'px';
    button.style.bottom = bottom + 'px';
  }

  function applyVisibility() {
    var hide = !session || (options.hidden ? Boolean(options.hidden(location.pathname)) : false);
    if (hide && isOpen) close();
    button.style.display = hide || isOpen ? 'none' : 'flex';
  }

  // ── 끌어 옮기기 + 누르기 ──
  function bindButton() {
    var drag = null;
    button.addEventListener('pointerdown', function (event) {
      if (event.button !== undefined && event.button !== 0) return;
      var rect = button.getBoundingClientRect();
      drag = { startX: event.clientX, startY: event.clientY, right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.bottom, moved: false };
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('pointermove', function (event) {
      if (!drag) return;
      var dx = event.clientX - drag.startX;
      var dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      var right = Math.max(4, Math.min(drag.right - dx, window.innerWidth - BUTTON_SIZE - 4));
      var bottom = Math.max(4, Math.min(drag.bottom - dy, window.innerHeight - BUTTON_SIZE - 4));
      button.style.right = right + 'px';
      button.style.bottom = bottom + 'px';
    });
    var finish = function (event) {
      if (!drag) return;
      var moved = drag.moved;
      drag = null;
      if (moved) {
        write(localStorage, KEY_POS, JSON.stringify({ right: parseFloat(button.style.right), bottom: parseFloat(button.style.bottom) }));
      } else if (event.type === 'pointerup') {
        open();
      }
    };
    button.addEventListener('pointerup', finish);
    button.addEventListener('pointercancel', finish);
    // 키보드로도 열 수 있게 (마우스 · 터치는 위 pointerup 이 처리한다)
    button.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
  }

  // ── 채팅창 ──
  function open() {
    if (isOpen || !session) return;
    isOpen = true;
    write(sessionStorage, KEY_OPEN, '1');
    var lang = currentLang();
    if (!frame || frameLang !== lang) {
      // 처음 열거나 언어가 바뀌었으면 화면을 새로 띄운다 — 준비되면 reqbot:ready 가 온다
      if (frame) frame.remove();
      frame = document.createElement('iframe');
      frame.title = LABEL[lang];
      frame.src = session.url + '/widget?site=' + encodeURIComponent(session.site) + '&lang=' + lang;
      frameLang = lang;
      panel.appendChild(frame);
    } else {
      toFrame({ type: 'reqbot:page', page: currentPage() });
      toFrame({ type: 'reqbot:shown' });
    }
    panel.classList.add('reqbot-open');
    applyVisibility();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    write(sessionStorage, KEY_OPEN, null);
    panel.classList.remove('reqbot-open');
    applyVisibility();
  }

  function dropFrame() {
    if (isOpen) close();
    if (frame) frame.remove();
    frame = null;
    frameLang = null;
  }

  function onMessage(event) {
    if (!session || !frame || event.origin !== session.origin || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'reqbot:ready') {
      freshSession().then(function (current) {
        if (current) toFrame({ type: 'reqbot:init', token: current.token, clientId: clientId(), page: currentPage(), lang: currentLang() });
      });
    } else if (data.type === 'reqbot:need-token') {
      fetchSession().then(function (next) {
        if (!next) return;   // 로그인이 풀렸다 — 채팅창이 새로고침 안내를 띄운다
        session = next;
        toFrame({ type: 'reqbot:token', token: next.token });
      });
    } else if (data.type === 'reqbot:close') {
      close();
    }
  }

  function build() {
    addStyle();
    var label = LABEL[currentLang()];
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'reqbot-button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6.5A8 8 0 0 1 13 4a8 8 0 0 1 8 8z"/><path d="M9 11h6M9 15h4"/></svg>';
    panel = document.createElement('div');
    panel.className = 'reqbot-panel';
    document.body.appendChild(button);
    document.body.appendChild(panel);
    bindButton();
    placeButton();
    applyVisibility();
    window.addEventListener('message', onMessage);
    window.addEventListener('resize', placeButton);
    // 채팅창을 누르면(글을 쓰려고 하면) 이 창의 초점이 틀 안으로 넘어간다 — 그때의 화면을 다시 알려 준다
    // (같은 주소에서 탭을 바꾸거나 창을 띄운 경우)
    window.addEventListener('blur', function () {
      if (isOpen && frame && document.activeElement === frame) toFrame({ type: 'reqbot:page', page: currentPage() });
    });
  }

  // 토큰을 받아 버튼을 켠다. 못 받으면(로그인 전 · 기능 꺼짐) 버튼을 만들지 않거나 숨긴다.
  var startSeq = 0;
  function start() {
    var seq = ++startSeq;
    fetchSession().then(function (first) {
      if (seq !== startSeq) return;   // 그 사이 shutdown 이나 다른 init 이 불렸다
      session = first;
      if (!first) {
        if (button) applyVisibility();
        return;
      }
      if (!button) build();
      placeButton();
      applyVisibility();
      // 화면을 옮기기 전에 열어 두었으면 다시 연다 (화면마다 새로 불러오는 사이트)
      if (read(sessionStorage, KEY_OPEN) === '1' && !(options.hidden && options.hidden(location.pathname))) open();
    });
  }

  window.ReqBot = {
    /**
     * 로그인한 사람에게 버튼을 만든다. 다시 부르면(다른 계정으로 로그인) 토큰과 채팅창을 새로 받는다.
     */
    init: function (opts) {
      if (!opts || !opts.tokenUrl) return;
      options = opts;
      if (button) dropFrame();
      session = null;
      var run = function () { start(); };
      if (document.body) run();
      else document.addEventListener('DOMContentLoaded', run);
    },
    /** 화면 주소나 언어가 바뀌었을 때 부른다 */
    update: function () {
      if (!button) return;
      var label = LABEL[currentLang()];
      button.title = label;
      button.setAttribute('aria-label', label);
      placeButton();
      applyVisibility();
      if (isOpen) toFrame({ type: 'reqbot:page', page: currentPage() });
    },
    /** 로그아웃했을 때 부른다 — 앞 사람의 토큰과 대화 화면을 남기지 않는다 */
    shutdown: function () {
      startSeq += 1;
      if (!button) return;
      dropFrame();
      session = null;
      write(sessionStorage, KEY_OPEN, null);
      applyVisibility();
    },
  };
})();
