/* 福大座位预约助手 - 前端逻辑
 * 数据流：账号 -> 查空座 -> 选时段 -> 选座 -> 确认预约 -> 我的预约
 * 所有预约接口都直连 aiot.fzu.edu.cn；若浏览器拦截跨域，自动回退到本地服务的 /api/proxy。
 */
(function () {
  'use strict';

  const API_DIRECT = 'https://aiot.fzu.edu.cn/api';
  const FZU_IBS_GET_TOKEN = 'https://aiot.fzu.edu.cn/api/admin/sso/getIbsToken';
  const FZU_SSO_AUTH_URL =
    'https://sso.fzu.edu.cn/oauth2.0/authorize?response_type=code&client_id=wlwxt&redirect_uri=' +
    encodeURIComponent(FZU_IBS_GET_TOKEN);
  const FZU_SSO_SERVICE_URL =
    'https://sso.fzu.edu.cn/oauth2.0/callbackAuthorize?client_id=wlwxt&redirect_uri=' +
    encodeURIComponent(FZU_IBS_GET_TOKEN) +
    '&response_type=code&client_name=CasOAuthClient';
  const FZU_SSO_RENEW_URL =
    'https://sso.fzu.edu.cn/login?service=' +
    encodeURIComponent(FZU_SSO_SERVICE_URL) +
    '&client_id=wlwxt&renew=true';
  const FZU_SSO_LOGOUT_URL = 'https://sso.fzu.edu.cn/logout';
  const IS_LOCAL_HOST =
    location.hostname === '127.0.0.1' ||
    location.hostname === 'localhost' ||
    location.protocol === 'file:';
  const LOCAL_API = location.protocol === 'file:' ? 'http://127.0.0.1:8765' : '';
  const LS_ACCOUNTS = 'fzu_seat_accounts_v1';
  const LS_ACTIVE = 'fzu_seat_active_v1';
  const LS_PREFS = 'fzu_seat_prefs_v2';

  const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const WEEK_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const LAYOUT = (window.SEAT_LAYOUT && window.SEAT_LAYOUT.floors) || {};

  Object.keys(LAYOUT).forEach(function (key) {
    const floor = LAYOUT[key];
    floor.byCode = {};
    (floor.seats || []).forEach(function (seat) {
      floor.byCode[seat[0]] = seat;
    });
  });

  const state = {
    view: 'home',
    params: {},
    accounts: [],
    activeId: '',
    account: null,

    floor: 5,
    date: '',
    ranges: [],

    seats: [],
    seatKey: '',
    seatReqKey: '',
    seatReqSeq: 0,
    selected: null,
    loadingSeats: false,
    seatsError: '',
    mapView: null,
    mapFloor: null,
    showLabels: false,
    mapTilt: false,
    miniTilt: false,

    tp: null,
    sheetMode: '',
    modalOk: null,
    busy: false,

    homeNotice: null,
    homeAppoints: [],
    homeLoadedAt: 0,
    homeLoading: false,
    stationRule: '',

    myAppoints: [],
    myFilter: '',
    myPage: 1,
    myTotal: 0,
    myLoadedAt: 0,
    myLoading: false,
    myError: '',

    lastOrder: null,
    serverOk: null,
    accountMsg: '',
    accountMode: 'token'
  };

  const FALLBACK_NOTICE = {
    title: '学习中心预约须知',
    date: '',
    content: '全天候可预约，学习中心开放时间为每天 8:00–22:30，特殊节假日另行通知。'
  };

  const STATUS_FILTERS = [
    { key: '', name: '全部' },
    { key: '2', name: '可签到' },
    { key: '0', name: '审核中' },
    { key: '1', name: '未通过' },
    { key: '3', name: '已取消' }
  ];

  const MAX_RANGES = 3;
  const MAX_RANGE_MINUTES = 240;
  const DAY_PRESET = [
    { begin: '09:00', end: '13:00' },
    { begin: '13:30', end: '17:30' },
    { begin: '18:00', end: '22:00' }
  ];

  const $ = function (sel, root) { return (root || document).querySelector(sel); };
  const $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function esc(value) {
    return String(value == null ? '' : value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }
  function attr(value) { return esc(value); }

  function pad2(n) { return String(n).padStart(2, '0'); }
  function isoDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function todayISO() { return isoDate(new Date()); }
  function addDays(dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return isoDate(d);
  }
  function weekdayCN(dateStr) { return WEEK[new Date(dateStr + 'T00:00:00').getDay()]; }
  function weekdayShort(dateStr) { return WEEK_SHORT[new Date(dateStr + 'T00:00:00').getDay()]; }
  function dateCN(dateStr) {
    const parts = String(dateStr || '').split('-');
    if (parts.length !== 3) return dateStr || '';
    return parts[0] + '年' + parts[1] + '月' + parts[2] + '日';
  }
  function dateWithWeek(dateStr) { return dateCN(dateStr) + ' ' + weekdayCN(dateStr); }
  function monthDay(dateStr) {
    const parts = String(dateStr || '').split('-');
    return parts.length === 3 ? parts[1] + '月' + parts[2] + '日' : dateStr || '';
  }
  function timeDisplay(t) {
    const s = String(t || '');
    const m = s.match(/^(\d{1,2}):(\d{2})/);
    if (!m) return s;
    return Number(m[1]) + ':' + m[2];
  }
  function timeMins(t) {
    const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  }
  function minsTime(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return pad2(h) + ':' + pad2(m);
  }
  function durationHours(begin, end) {
    return (timeMins(end) - timeMins(begin)) / 60;
  }
  function slotTimeText(mins) { return Number(mins / 60 | 0) + ':' + pad2(mins % 60); }

  function defaultSlot() {
    const now = new Date();
    const today = isoDate(now);
    let date = today;
    let mins;
    if (now.getHours() >= 22) {
      date = addDays(today, 1);
      mins = 8 * 60;
    } else if (now.getHours() < 8) {
      mins = 8 * 60;
    } else {
      mins = now.getMinutes() < 30 ? now.getHours() * 60 + 30 : (now.getHours() + 1) * 60;
    }
    if (mins < 8 * 60) mins = 8 * 60;
    if (mins >= 22 * 60 + 30) {
      date = addDays(today, 1);
      mins = 8 * 60;
    }
    let end = mins + 60;
    if (end > 22 * 60 + 30) end = 22 * 60 + 30;
    if (end - mins < 30) {
      date = addDays(today, 1);
      mins = 8 * 60;
      end = 9 * 60;
    }
    return { date: date, begin: minsTime(mins), end: minsTime(end) };
  }

  function cloneRange(r) { return { begin: r.begin, end: r.end }; }
  function sortRanges(list) {
    return (list || []).map(cloneRange).sort(function (a, b) {
      return timeMins(a.begin) - timeMins(b.begin);
    });
  }
  function rangesKey(list) {
    return sortRanges(list).map(function (r) { return r.begin + '-' + r.end; }).join(',');
  }
  function rangeLabel(r) {
    return timeDisplay(r.begin) + '~' + timeDisplay(r.end);
  }
  function rangesLabel(list) {
    return sortRanges(list).map(rangeLabel).join('、');
  }
  function totalRangeHours(list) {
    return (list || []).reduce(function (sum, r) {
      return sum + (timeMins(r.end) - timeMins(r.begin)) / 60;
    }, 0);
  }
  function rangesOverlap(a, b) {
    return timeMins(a.begin) < timeMins(b.end) && timeMins(b.begin) < timeMins(a.end);
  }
  function rangesConflict(list, candidate) {
    return (list || []).some(function (r) { return rangesOverlap(r, candidate); });
  }
  function rangeIsPast(date, r) {
    return isSlotPast(date, r.begin) || isSlotPast(date, r.end);
  }
  function fmtRangeChips(list, cls) {
    return sortRanges(list).map(function (r) {
      return '<span class="' + (cls || 'range-summary-chip') + '">' + esc(rangeLabel(r)) + '</span>';
    }).join('');
  }

  function extractToken(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    let m = s.match(/[?&#]token=([0-9a-fA-F-]{20,})/);
    if (m) return m[1];
    m = s.match(/^[0-9a-fA-F-]{20,}$/);
    if (m) return s;
    m = s.match(/token=([0-9a-fA-F-]{20,})/);
    if (m) return m[1];
    return '';
  }
  function maskToken(token) {
    const s = String(token || '');
    if (!s) return '';
    if (s.length <= 14) return s;
    return s.slice(0, 6) + '…' + s.slice(-5);
  }
  function initials(name) {
    const s = String(name || '?').trim();
    return s ? s.slice(0, 1) : '?';
  }
  function fmtRelativeDate(dateStr) {
    if (dateStr === todayISO()) return '今天';
    if (dateStr === addDays(todayISO(), 1)) return '明天';
    return '';
  }

  // ---------------------------------------------------------------- storage

  function loadAccounts() {
    try {
      const list = JSON.parse(localStorage.getItem(LS_ACCOUNTS) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }
  function saveAccounts(list) {
    localStorage.setItem(LS_ACCOUNTS, JSON.stringify(list || []));
  }
  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(LS_PREFS) || '{}') || {}; } catch (e) { return {}; }
  }
  function savePrefs(patch) {
    const prefs = Object.assign(loadPrefs(), patch || {});
    localStorage.setItem(LS_PREFS, JSON.stringify(prefs));
  }

  function refreshAccountState() {
    state.accounts = loadAccounts();
    const stored = localStorage.getItem(LS_ACTIVE) || '';
    const exists = state.accounts.some(function (a) { return a.id === stored; });
    state.activeId = exists ? stored : (state.accounts[0] ? state.accounts[0].id : '');
    if (state.activeId) localStorage.setItem(LS_ACTIVE, state.activeId);
    else localStorage.removeItem(LS_ACTIVE);
    state.account = state.accounts.find(function (a) { return a.id === state.activeId; }) || null;
  }

  function setActiveId(id) {
    const exists = state.accounts.some(function (a) { return a.id === id; });
    if (!exists) return;
    localStorage.setItem(LS_ACTIVE, id);
    state.activeId = id;
    state.account = state.accounts.find(function (a) { return a.id === id; }) || null;
  }

  function upsertAccount(data) {
    const token = String(data.token || '');
    const list = loadAccounts();
    let acc = list.find(function (a) {
      return a.token === token ||
        (data.userId && a.userId === data.userId) ||
        (data.name && a.name === data.name && !data.userId);
    });
    if (!acc) {
      acc = {
        id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)),
        name: data.name || data.userName || data.userId || '未命名',
        token: token,
        userName: data.userName || '',
        userId: data.userId || ''
      };
      list.push(acc);
    } else {
      acc.token = token;
      if (data.name) acc.name = data.name;
      if (data.userName) acc.userName = data.userName;
      if (data.userId) acc.userId = data.userId;
    }
    saveAccounts(list);
    setActiveId(acc.id);
    refreshAccountState();
    return acc;
  }

  function removeAccount(id) {
    const list = loadAccounts().filter(function (a) { return a.id !== id; });
    saveAccounts(list);
    if (localStorage.getItem(LS_ACTIVE) === id) {
      if (list[0]) localStorage.setItem(LS_ACTIVE, list[0].id);
      else localStorage.removeItem(LS_ACTIVE);
    }
    refreshAccountState();
  }

  // ---------------------------------------------------------------- network

  function timeoutFetch(url, options, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, ms || 30000);
    return fetch(url, Object.assign({}, options || {}, { signal: ctrl.signal }))
      .finally(function () { clearTimeout(timer); });
  }

  async function readApiResponse(res) {
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    if (res.status === 401 || res.status === 403) {
      const err = new Error('登录状态已失效，请重新添加账号');
      err.auth = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error((data && data.msg) || ('HTTP ' + res.status));
    }
    if (!data) throw new Error('接口返回格式异常');
    if (String(data.code) === '401' || String(data.code) === '403') {
      const err = new Error(data.msg || '登录状态已失效，请重新添加账号');
      err.auth = true;
      throw err;
    }
    return data;
  }

  async function api(path, body, token, options) {
    token = token || (state.account && state.account.token) || '';
    options = options || {};
    if (!token) {
      const err = new Error('请先添加账号');
      err.auth = true;
      throw err;
    }
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/plain, */*',
      'token': token
    };
    try {
      const res = await timeoutFetch(API_DIRECT + path, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body || {})
      }, options.timeout || 30000);
      return await readApiResponse(res);
    } catch (err) {
      if (err && err.auth) throw err;
      const canUseProxy = options.proxy !== false && (state.serverOk === true || (IS_LOCAL_HOST && state.serverOk !== false));
      if (!canUseProxy) {
        const message = err && err.name === 'AbortError'
          ? '请求超时，请检查网络后重试'
          : '直连学校接口失败，请确认处于中国大陆/校园网环境（如开了代理，请对 aiot.fzu.edu.cn 直连后重试）';
        const wrapped = new Error(message);
        wrapped.original = err;
        throw wrapped;
      }
      // CORS / 网络问题：走本地或同源服务代理
      try {
        const res = await timeoutFetch((LOCAL_API || '') + '/api/proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ path: path, body: body || {}, token: token })
        }, options.timeout || 35000);
        return await readApiResponse(res);
      } catch (proxyErr) {
        if (proxyErr && proxyErr.auth) throw proxyErr;
        const message = err && err.name === 'AbortError'
          ? '请求超时，请检查网络'
          : '网络请求失败，请确认处于国内网络环境或检查服务状态';
        const wrapped = new Error(message);
        wrapped.original = err;
        throw wrapped;
      }
    }
  }

  async function checkServer(manual) {
    try {
      const res = await timeoutFetch((LOCAL_API || '') + '/api/health', { cache: 'no-store' }, 3500);
      const data = await res.json();
      state.serverOk = !!(res.ok && data && data.ok);
    } catch (e) {
      state.serverOk = false;
    }
    updateServerIndicator();
    if (state.sheetMode === 'account' && state.accountMode === 'pwd') {
      renderAccountSheet();
    }
    if (manual) {
      if (state.serverOk) {
        toast(IS_LOCAL_HOST ? '本地登录与代理服务运行正常' : '无状态服务在线（零存储模式）', 'success', 2800);
      } else {
        toast('当前为纯前端直连模式：浏览器直连学校接口，服务端零存储', 'success', 3200);
      }
    }
    return state.serverOk;
  }

  // ---------------------------------------------------------------- toast / sheets

  let toastTimer = null;
  function toast(message, type, ms) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = String(message || '');
    el.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, ms || 2800);
  }

  function showSheet(html, kind, mode) {
    const sheet = $('#sheet');
    const overlay = $('#overlay');
    if (!sheet || !overlay) return;
    state.sheetMode = mode || '';
    sheet.dataset.mode = mode || '';
    sheet.className = 'sheet ' + (kind || 'bottom');
    sheet.innerHTML = html;
    overlay.classList.remove('hidden');
    requestAnimationFrame(function () {
      overlay.classList.add('show');
      sheet.classList.add('show');
    });
  }

  function closeSheet() {
    const sheet = $('#sheet');
    const overlay = $('#overlay');
    if (!sheet || !overlay) return;
    state.modalOk = null;
    state.sheetMode = '';
    sheet.classList.remove('show');
    overlay.classList.remove('show');
    setTimeout(function () {
      if (!sheet.classList.contains('show')) {
        sheet.classList.add('hidden');
        sheet.innerHTML = '';
      }
      if (!overlay.classList.contains('show')) overlay.classList.add('hidden');
    }, 260);
  }

  function showModal(html, mode) {
    showSheet(html, 'modal', mode || 'modal');
  }

  function confirmModal(title, message, okText, onOk) {
    state.modalOk = onOk;
    showModal(
      '<div class="sheet-head"><div class="sheet-title">' + esc(title) + '</div>' +
      '<button class="sheet-close" type="button" onclick="App.closeSheet()" aria-label="关闭">×</button></div>' +
      '<div class="sheet-body"><div class="notice-content">' + message + '</div>' +
      '<div class="confirm-actions">' +
      '<button class="btn ghost" type="button" onclick="App.closeSheet()">返回</button>' +
      '<button class="btn primary" type="button" onclick="App.modalConfirm()">' + esc(okText || '确定') + '</button>' +
      '</div></div>',
      'confirm'
    );
  }

  function htmlToText(html) {
    try {
      const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
      return (doc.body && doc.body.textContent || '').trim();
    } catch (e) { return String(html || '').replace(/<[^>]+>/g, '').trim(); }
  }

  function openNotice() {
    const notice = state.homeNotice || FALLBACK_NOTICE;
    const text = notice.content || htmlToText(notice.contentHtml || '') || '';
    showModal(
      '<div class="sheet-head"><div class="sheet-title">' + esc(notice.title || '预约须知') + '</div>' +
      '<button class="sheet-close" type="button" onclick="App.closeSheet()" aria-label="关闭">×</button></div>' +
      '<div class="sheet-body"><div class="notice-content">' + esc(text) + '</div></div>',
      'notice'
    );
  }

  function openFire(floor) {
    const f = Number(floor) === 4 ? 4 : 5;
    showModal(
      '<div class="sheet-head"><div class="sheet-title">火灾逃生通道示意图</div>' +
      '<button class="sheet-close" type="button" onclick="App.closeSheet()" aria-label="关闭">×</button></div>' +
      '<div class="sheet-body">' +
      '<div class="seg" style="margin-bottom:12px">' +
      '<button class="' + (f === 4 ? 'active' : '') + '" onclick="App.openFire(4)">4F</button>' +
      '<button class="' + (f === 5 ? 'active' : '') + '" onclick="App.openFire(5)">5F</button>' +
      '</div>' +
      '<img class="fire-modal-img" src="assets/fire-' + f + 'f.jpg" alt="' + f + 'F 火灾逃生通道示意图" />' +
      '<p class="form-note" style="margin-top:10px">遇紧急情况请按图示最近通道，经楼梯撤离，切勿使用电梯。</p>' +
      '</div>',
      'fire'
    );
  }

  // ---------------------------------------------------------------- routing / render

  function parseRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    const parts = raw.split('?');
    const path = parts[0] || 'home';
    const params = {};
    try {
      new URLSearchParams(parts[1] || '').forEach(function (value, key) { params[key] = value; });
    } catch (e) { /* ignore */ }
    return { path: path, params: params };
  }

  function go(path) {
    const clean = String(path || 'home').replace(/^#?\/?/, '');
    const target = '#/' + clean;
    if (location.hash === target) route();
    else location.hash = target;
  }

  function route() {
    const r = parseRoute();
    const allowed = ['home', 'station', 'booking', 'my', 'success'];
    if (allowed.indexOf(r.path) === -1) {
      location.replace('#/home');
      return;
    }
    state.view = r.path;
    state.params = r.params;
    if (r.params.floor && (Number(r.params.floor) === 4 || Number(r.params.floor) === 5)) {
      state.floor = Number(r.params.floor);
    }
    render();
    window.scrollTo(0, 0);

    if (state.view === 'home') loadHome();
    if (state.view === 'station') loadStationRule();
    if (state.view === 'booking') {
      setTimeout(function () { ensureSeats(); }, 0);
    }
    if (state.view === 'my') {
      if (!state.myLoadedAt || Date.now() - state.myLoadedAt > 30000) loadMy(true);
    }
  }

  function render() {
    stopMapAnim();
    const app = $('#app');
    const tabbar = $('#tabbar');
    const view = $('#view');
    if (!app || !view) return;

    const hasTab = state.view === 'home' || state.view === 'my';
    app.classList.toggle('has-tabbar', hasTab);
    app.classList.toggle('has-footer', state.view === 'station' || state.view === 'booking');
    if (tabbar) {
      tabbar.classList.toggle('hidden', !hasTab);
      $$('.tab', tabbar).forEach(function (tab) {
        tab.classList.toggle('active', tab.dataset.tab === state.view);
      });
    }
    const desktopNav = $('#desktopNav');
    if (desktopNav) {
      const showDesktopNav = state.view === 'home';
      desktopNav.classList.toggle('hidden', !showDesktopNav);
      $$('[data-nav]', desktopNav).forEach(function (btn) {
        btn.classList.toggle('active', btn.dataset.nav === state.view);
      });
      const accountBtn = $('.dn-account', desktopNav);
      if (accountBtn) {
        accountBtn.textContent = state.account
          ? (state.account.userName || state.account.name || '账号')
          : '账号';
      }
    }

    let html = '';
    if (state.view === 'home') html = homeTpl();
    else if (state.view === 'station') html = stationTpl();
    else if (state.view === 'booking') html = bookingTpl();
    else if (state.view === 'my') html = myTpl();
    else if (state.view === 'success') html = successTpl();
    view.innerHTML = html;

    if (state.view === 'booking') afterBookingRender();
  }

  // ---------------------------------------------------------------- home

  function homeTpl() {
    const acc = state.account;
    const accountChip = acc
      ? '<button class="account-chip" type="button" onclick="App.openAccountSheet()">' +
        '<span class="avatar">' + esc(initials(acc.userName || acc.name)) + '</span>' +
        '<span class="account-chip-text"><span class="account-chip-name">' + esc(acc.userName || acc.name) + '</span>' +
        '<span class="account-chip-id">' + esc(acc.userId || '已登录') + '</span></span></button>'
      : '<button class="account-chip" type="button" onclick="App.openAccountSheet()">' +
        '<span class="avatar">＋</span><span class="account-chip-text"><span class="account-chip-name">添加账号</span>' +
        '<span class="account-chip-id">开始预约</span></span></button>';

    const services = [
      { name: '学习中心', icon: '🎓', hot: true, action: "App.go('station')" },
      { name: '图书馆', icon: '📚', disabled: true },
      { name: '党建馆', icon: '🏛️', disabled: true },
      { name: '学生社区', icon: '🏘️', disabled: true },
      { name: '梅努斯学院', icon: '🏫', disabled: true },
      { name: '铜盘校区', icon: '📍', disabled: true },
      { name: '校史馆', icon: '🏺', disabled: true },
      { name: '风雨馆', icon: '🏟️', disabled: true }
    ];
    const serviceHtml = services.map(function (s) {
      const cls = 'service' + (s.hot ? ' hot' : '') + (s.disabled ? ' disabled' : '');
      const click = s.action || ("App.soon('" + esc(s.name) + "')");
      return '<button class="' + cls + '" type="button" onclick="' + click + '">' +
        '<span class="service-icon">' + s.icon + '</span><span>' + esc(s.name) + '</span></button>';
    }).join('');

    return '<div class="hero">' +
      '<div class="hero-top"><div class="hero-brand">福州大学<small>综合预约平台</small></div>' + accountChip + '</div>' +
      '<div class="hero-greet">' + (acc ? '欢迎回来' : '欢迎使用') +
      '<strong>' + (acc ? esc(acc.userName || acc.name) : '添加账号，开始预约') + '</strong></div>' +
      '<div class="hero-tip">本地运行 · 账号数据只保存在此浏览器</div>' +
      '<div class="hero-quick">' +
      '<span>学习中心 · 4F / 5F</span>' +
      '<strong>一天三段，一次约满</strong>' +
      '<button type="button" onclick="App.go(\'station\')">去选座 →</button>' +
      '</div>' +
      '</div>' +
      '<div class="home-main">' +
      '<div class="home-primary">' +
      '<div class="services">' + serviceHtml + '</div>' +
      '<div class="section-head"><h2>预约公告</h2><button class="link" type="button" onclick="App.openNotice()">查看须知 ›</button></div>' +
      '<div class="card" id="homeNotice">' + homeNoticeHtml() + '</div>' +
      '</div>' +
      '<aside class="home-secondary">' +
      '<div class="section-head"><h2>我的预约</h2><button class="link" type="button" onclick="App.go(\'my\')">全部 ›</button></div>' +
      '<div class="card" id="homeAppts">' + homeApptsHtml() + '</div>' +
      '</aside>' +
      '</div>' +
      '<div class="home-footer">预约后请按当天对应账号进馆扫码<br>' +
      '<a href="advanced.html">高级工具：周计划 / 多账号轮换</a> · 仅供个人学习使用</div>';
  }

  function homeNoticeHtml() {
    const notice = state.homeNotice || FALLBACK_NOTICE;
    const d = String(notice.updateTime || notice.date || '').slice(0, 10);
    const day = d ? d.slice(8, 10) : '--';
    const month = d ? d.slice(5, 7) + '月' : '须知';
    return '<button class="notice" type="button" onclick="App.openNotice()">' +
      '<div class="notice-date">' + esc(day) + '<small>' + esc(month) + '</small></div>' +
      '<div class="notice-body"><div class="notice-title">' + esc(notice.title || '学习中心预约须知') + '</div>' +
      '<div class="notice-sub">' + esc(notice.content || htmlToText(notice.contentHtml || '') || '点击查看预约规则') + '</div></div>' +
      '<div class="notice-arrow">›</div></button>';
  }

  function homeApptsHtml() {
    if (!state.account) {
      return '<div class="empty"><div class="big">👤</div>添加账号后可查看预约记录' +
        '<div style="margin-top:12px"><button class="btn small soft" type="button" onclick="App.openAccountSheet()">添加账号</button></div></div>';
    }
    if (state.homeLoading && !state.homeAppoints.length) {
      return '<div class="empty">加载中…</div>';
    }
    if (!state.homeAppoints.length) {
      return '<div class="empty"><div class="big">🗓️</div>暂无预约记录' +
        '<div style="margin-top:12px"><button class="btn small soft" type="button" onclick="App.go(\'station\')">去预约</button></div></div>';
    }
    return state.homeAppoints.map(function (item) {
      const st = statusInfo(item);
      return '<button class="home-appt" type="button" onclick="App.go(\'my\')">' +
        '<span class="dot" style="background:' + st.dot + '"></span>' +
        '<span class="meta"><span class="title">' + esc(dateCN(item.date).replace(/^\d+年/, '')) + ' · ' +
        esc(timeDisplay(item.beginTime)) + '–' + esc(timeDisplay(item.endTime)) + '</span>' +
        '<span class="sub">' + esc(item.regionName || '学习中心') + ' · ' + esc(item.floor) + 'F · ' +
        (item.spaceName ? '座位 ' + esc(item.spaceName) : esc(item.spaceName || '')) + ' · ' + esc(st.label) + '</span></span>' +
        '<span class="notice-arrow">›</span></button>';
    }).join('');
  }

  async function loadHome() {
    if (!state.account) {
      state.homeNotice = state.homeNotice || FALLBACK_NOTICE;
      state.homeAppoints = [];
      refreshHomeParts();
      return;
    }
    if (state.homeLoading) return;
    if (state.homeLoadedAt && Date.now() - state.homeLoadedAt < 25000) {
      refreshHomeParts();
      return;
    }
    state.homeLoading = true;
    refreshHomeParts();
    const token = state.account.token;
    const results = await Promise.allSettled([
      api('/ibs/system/app/querySpacePage', { currentPage: 1, pageSize: 3 }, token),
      api('/ibs/spaceAppoint/app/queryMyAppoint', { currentPage: 1, pageSize: 3, auditStatus: '', spaceName: '' }, token)
    ]);
    if (results[0].status === 'fulfilled') {
      const list = results[0].value.dataList || [];
      const item = list[0];
      if (item) {
        state.homeNotice = {
          title: item.title || '学习中心通知',
          content: item.content || htmlToText(item.contentHtml || ''),
          contentHtml: item.contentHtml || '',
          updateTime: item.updateTime || item.date || ''
        };
      }
    }
    if (results[1].status === 'fulfilled') {
      state.homeAppoints = results[1].value.dataList || [];
    } else {
      state.homeAppoints = [];
    }
    state.homeLoading = false;
    state.homeLoadedAt = Date.now();
    refreshHomeParts();
  }

  function refreshHomeParts() {
    if (state.view !== 'home') return;
    const notice = $('#homeNotice');
    if (notice) notice.innerHTML = homeNoticeHtml();
    const appts = $('#homeAppts');
    if (appts) appts.innerHTML = homeApptsHtml();
  }

  function soon(name) {
    toast(name + '暂未开放，目前仅支持学习中心', '', 2800);
  }

  // ---------------------------------------------------------------- station

  function stationTpl() {
    const floor = state.floor;
    const layout = LAYOUT[String(floor)] || {};
    const seatCount = (layout.seats || []).length;
    const rule = state.stationRule ||
      '全天候可预约，学习中心开放时间为每天 08:00–22:30。\n每日最多 3 个未完成预约，单次预约最长 4 小时。\n审核通过后会有短信通知，请按当天对应账号进馆扫码。';
    return '<header class="topbar">' +
      '<div class="topbar-side"><button class="icon-btn" type="button" onclick="App.go(\'home\')" aria-label="返回">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg></button></div>' +
      '<div class="topbar-title">学习中心</div>' +
      '<div class="topbar-side right"><button class="topbar-action" type="button" onclick="App.openAccountSheet()">账号</button></div></header>' +
      '<div class="page">' +
      '<div class="station-layout">' +
      '<div class="station-main">' +
      '<div class="model-card">' +
      '<div class="model-head"><span class="model-title">3D 模型展示</span><span class="model-badge">' + floor + 'F · ' + seatCount + ' 个座位</span></div>' +
      '<div class="mini-stage' + (state.miniTilt ? ' tilted' : '') + '" id="miniStage">' +
      '<div class="mini-controls"><button type="button" id="miniTiltBtn" onclick="App.toggleMiniTilt()">' + (state.miniTilt ? '平面视图' : '3D 视角') + '</button></div>' +
      miniSvg(floor) + '</div>' +
      '<div class="floor-tabs">' +
      '<button class="floor-tab' + (floor === 4 ? ' active' : '') + '" type="button" onclick="App.setFloor(4)">4F</button>' +
      '<button class="floor-tab' + (floor === 5 ? ' active' : '') + '" type="button" onclick="App.setFloor(5)">5F</button>' +
      '</div></div>' +
      '<div class="section-head"><h2>火灾逃生通道示意图</h2><span class="link">点击放大</span></div>' +
      '<div class="fire-grid">' +
      '<button class="fire-thumb" type="button" onclick="App.openFire(4)"><img src="assets/fire-4f.jpg" alt="4F 火灾逃生图" loading="lazy"><span>4F</span></button>' +
      '<button class="fire-thumb" type="button" onclick="App.openFire(5)"><img src="assets/fire-5f.jpg" alt="5F 火灾逃生图" loading="lazy"><span>5F</span></button>' +
      '</div>' +
      '</div>' +
      '<aside class="station-side">' +
      '<div class="station-card">' +
      '<div class="station-row"><div class="station-icon">📋</div><div><div class="t">预约须知</div><div class="s" id="ruleText">' + esc(rule) + '</div></div></div>' +
      '<div class="station-row"><div class="station-icon">⏰</div><div><div class="t">开放时间</div><div class="s">每天 08:00–22:30 · 特殊节假日另行通知</div></div></div>' +
      '<div class="station-row"><div class="station-icon">💡</div><div><div class="t">预约规则</div><div class="s">每号最多 3 个未完成预约 · 单段 ≤ 4 小时 · 审核通过短信通知 · 进馆需当天账号扫码</div></div></div>' +
      '</div>' +
      '<div class="footer-bar">' +
      '<button class="btn ghost back" type="button" onclick="App.go(\'home\')">返回</button>' +
      '<button class="btn primary" type="button" onclick="App.go(\'booking?floor=' + floor + '\')">我要预约</button>' +
      '</div>' +
      '</aside>' +
      '</div>' +
      '</div>';
  }

  function miniSvg(floor) {
    const layout = LAYOUT[String(floor)];
    if (!layout) return '<div class="empty">暂无楼层模型</div>';
    const b = layout.bounds;
    const parts = ['<svg class="mini-plan" viewBox="' + b[0] + ' ' + b[1] + ' ' + (b[2] - b[0]) + ' ' + (b[3] - b[1]) + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true" style="pointer-events:none">'];
    parts.push('<image href="' + attr(layout.texture) + '" x="' + b[0] + '" y="' + b[1] + '" width="' + (b[2] - b[0]) + '" height="' + (b[3] - b[1]) + '" preserveAspectRatio="none"></image>');
    (layout.seats || []).forEach(function (seat) {
      const x = seat[1], z = seat[2], w = seat[3], d = seat[4], rot = seat[5];
      parts.push('<g class="seat free mini">' +
        '<rect x="' + (x - w / 2).toFixed(3) + '" y="' + (z - d / 2).toFixed(3) + '" width="' + w.toFixed(3) + '" height="' + d.toFixed(3) + '" rx="' + (Math.min(w, d) * 0.16).toFixed(3) + '" transform="rotate(' + rot + ' ' + x.toFixed(3) + ' ' + z.toFixed(3) + ')"></rect></g>');
    });
    parts.push('</svg>');
    return parts.join('');
  }

  async function loadStationRule() {
    if (!state.account || state.stationRule) return;
    try {
      const res = await api('/ibs/system/app/queryExplain', { region: 1 });
      const list = (res.dataList || [])[0];
      if (list && Array.isArray(list.contentList) && list.contentList.length) {
        state.stationRule = list.contentList.join('\n');
        const el = $('#ruleText');
        if (el) el.textContent = state.stationRule;
      }
    } catch (e) { /* 使用默认规则 */ }
  }

  // ---------------------------------------------------------------- booking

  function currentSeatKey() {
    return state.floor + '|' + state.date + '|' + rangesKey(state.ranges);
  }

  function bookingTpl() {
    const ranges = sortRanges(state.ranges);
    const n = ranges.length;
    const first = ranges[0] || { begin: '', end: '' };
    const timeValue = n > 1
      ? dateWithWeek(state.date) + ' · ' + n + ' 个时段'
      : dateWithWeek(state.date) + ' ' + timeDisplay(first.begin) + '~' + timeDisplay(first.end);
    const poolTitle = n > 1 ? n + ' 段均可约座位' : '当前可约座位';
    return '<header class="topbar">' +
      '<div class="topbar-side"><button class="icon-btn" type="button" onclick="App.go(\'station\')" aria-label="返回">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg></button></div>' +
      '<div class="topbar-title">学习中心</div>' +
      '<div class="topbar-side right"><button class="topbar-action" type="button" onclick="App.go(\'station\')">' + state.floor + 'F</button></div></header>' +
      '<div class="booking-head"><div class="hint">' + (n > 1 ? '请选择全时段都可约的座位' : '请选择要预约的座位') + '</div>' +
      '<div style="display:flex;align-items:center;gap:6px">' +
      '<button class="floor-pill" type="button" onclick="App.openSeatList()">列表</button>' +
      '<span class="floor-pill" id="mapCount">—</span></div></div>' +
      '<div class="booking-layout">' +
      '<div class="booking-main">' +
      '<div class="map-card">' +
      '<div class="map-toolbar">' +
      '<label class="search-box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
      '<input id="seatSearch" placeholder="搜索座位号，如 844" inputmode="text" /></label>' +
      '<button class="tool-btn" type="button" onclick="App.searchSeat()">查找</button>' +
      '<button class="tool-btn" type="button" id="btnLabels" onclick="App.toggleLabels()">座号</button>' +
      '</div>' +
      '<div class="map-alert hidden" id="mapAlert"></div>' +
      '<div class="map-wrap' + (state.mapTilt ? ' tilted' : '') + '" id="mapWrap">' +
      '<div id="mapHost"></div>' +
      '<div class="map-controls">' +
      '<button type="button" onclick="App.mapZoom(1.45)" aria-label="放大">+</button>' +
      '<button type="button" onclick="App.mapZoom(0.69)" aria-label="缩小">−</button>' +
      '<button type="button" onclick="App.mapFit()" aria-label="复原">⌂</button>' +
      '<button class="tilt" type="button" id="btnTilt" onclick="App.toggleMapTilt()">' + (state.mapTilt ? '平面' : '3D') + '</button>' +
      '</div>' +
      '<div class="map-loading" id="mapLoading"><span class="spin"></span><span id="mapLoadingText">正在查询空座…</span></div>' +
      '<div class="map-empty hidden" id="mapEmpty"></div>' +
      '</div>' +
      '<div class="legend"><span><i class="swatch"></i>可预约</span><span><i class="swatch sel"></i>已选中</span><span><i class="swatch busy"></i>不可预约</span></div>' +
      '</div>' +
      '</div>' +
      '<aside class="booking-side">' +
      '<div class="time-card">' +
      '<button class="time-row" type="button" onclick="App.openTimeSheet()">' +
      '<span class="label">预约时间</span><span class="value">' + esc(timeValue) + '</span></button>' +
      (n > 1 ? '<div class="range-summary">' + fmtRangeChips(ranges) + '</div>' : '') + '</div>' +
      '<div class="seat-pool" id="seatPool">' +
      '<div class="seat-pool-head"><span id="poolTitle">' + esc(poolTitle) + '</span><span class="tiny muted" id="poolCount">—</span></div>' +
      '<div class="seat-pool-list" id="poolList"><span class="pool-empty">查询中…</span></div>' +
      '</div>' +
      '<div class="selected-card"><div class="selected-title">当前已选</div><div class="selected-list" id="selectedList"></div></div>' +
      '<div class="booking-tip"><b>提示：</b>可一次选择多个时段，座位必须在所有时段都可约；点击座位后地图会自动放大并锁定。' +
      (state.floor === 4 ? ' 4F 座位较多，建议双指缩放或直接搜索座位号。' : '') +
      '<span id="unmappedTip"></span></div>' +
      '<div class="footer-bar">' +
      '<button class="btn ghost back" type="button" onclick="App.go(\'station\')">返回</button>' +
      '<button class="btn primary" type="button" id="btnConfirmBooking" onclick="App.confirmBooking()" disabled>' + (n > 1 ? '确定预约（' + n + ' 段）' : '确定预约') + '</button>' +
      '</div>' +
      '</aside>' +
      '</div>';
  }

  function afterBookingRender() {
    renderSeatMap();
    renderSelected();
    bindMap();
  }

  function showMapLoading() {
    const loading = $('#mapLoading');
    const empty = $('#mapEmpty');
    const alert = $('#mapAlert');
    const text = $('#mapLoadingText');
    if (loading) loading.classList.remove('hidden');
    if (empty) empty.classList.add('hidden');
    if (alert) alert.classList.add('hidden');
    if (text) {
      text.textContent = state.ranges.length > 1
        ? '正在查询 ' + state.ranges.length + ' 个时段的空座…'
        : '正在查询空座…';
    }
    const poolList = $('#poolList');
    const poolCount = $('#poolCount');
    const poolTitle = $('#poolTitle');
    if (poolList) poolList.innerHTML = '<span class="pool-empty">查询中…</span>';
    if (poolCount) poolCount.textContent = '—';
    if (poolTitle) poolTitle.textContent = state.ranges.length > 1 ? state.ranges.length + ' 段均可约座位' : '当前可约座位';
  }
  function hideMapLoading() {
    const loading = $('#mapLoading');
    if (loading) loading.classList.add('hidden');
  }
  function showMapEmpty(message, auth) {
    hideMapLoading();
    const host = $('#mapHost');
    if (host) host.innerHTML = '';
    const alert = $('#mapAlert');
    if (alert) alert.classList.add('hidden');
    const empty = $('#mapEmpty');
    if (!empty) return;
    empty.innerHTML = '<div>' + esc(message) +
      '<div style="margin-top:12px"><button class="btn small ' + (auth ? 'primary' : 'soft') + '" type="button" onclick="' +
      (auth ? 'App.openAccountSheet()' : 'App.retrySeats()') + '">' +
      (auth ? '添加 / 切换账号' : '重新查询') + '</button></div></div>';
    empty.classList.remove('hidden');
    const count = $('#mapCount');
    if (count) count.textContent = '—';
    const poolList = $('#poolList');
    const poolCount = $('#poolCount');
    if (poolList) poolList.innerHTML = '<span class="pool-empty">暂无数据</span>';
    if (poolCount) poolCount.textContent = '—';
  }

  async function ensureSeats(force) {
    const key = currentSeatKey();
    const ranges = sortRanges(state.ranges);
    if (!ranges.length) {
      showMapEmpty('请先选择预约时段');
      return;
    }
    if (!force && state.seatKey === key && state.seats.length) {
      renderSeatMap();
      return;
    }
    // 同一时间段的请求已经在路上时不必重复；换时间段 / force 时开启新请求，
    // 旧请求返回后通过序号丢弃，避免「时间已改、座位还是旧时段」的竞态。
    if (!force && state.loadingSeats && state.seatReqKey === key) return;
    if (!state.account) {
      showMapEmpty('请先添加账号，再查询和预约座位', true);
      return;
    }
    const seq = ++state.seatReqSeq;
    state.loadingSeats = true;
    state.seatReqKey = key;
    state.seatsError = '';
    showMapLoading();
    try {
      const requests = ranges.map(function (r, idx) {
        return api('/ibs/spaceAppoint/app/queryStationStatusByTime', {
          beginTime: state.date + ' ' + r.begin,
          endTime: state.date + ' ' + r.end,
          floorLike: String(state.floor),
          parentId: null,
          region: 1
        }, null, { timeout: 45000 }).then(function (res) {
          if (String(res.code) !== '0') throw new Error(res.msg || '查询空座失败');
          return Array.isArray(res.dataList) ? res.dataList : [];
        }).catch(function (err) {
          err.rangeIndex = idx;
          err.rangeLabel = rangeLabel(r);
          throw err;
        });
      });
      const results = await Promise.all(requests);
      if (seq !== state.seatReqSeq || currentSeatKey() !== key) return;
      const maps = results.map(function (rows) {
        const map = new Map();
        rows.forEach(function (row) { map.set(String(row.id), row); });
        return map;
      });
      const base = results[0] || [];
      state.seats = base.map(function (row) {
        let freeCount = 0;
        maps.forEach(function (map) {
          const hit = map.get(String(row.id));
          if (hit && Number(hit.spaceStatus) === 0) freeCount += 1;
        });
        const allFree = freeCount === maps.length;
        return Object.assign({}, row, {
          spaceStatus: allFree ? 0 : 1,
          _freeRangeCount: freeCount,
          _rangeCount: maps.length
        });
      });
      state.seatKey = key;
      state.selected = null;
      renderSeatMap();
      renderSelected();
      if (!state.seats.length) {
        showMapEmpty('所选时段没有共同可预约的座位，请更换时段或楼层');
      }
    } catch (err) {
      if (seq !== state.seatReqSeq || currentSeatKey() !== key) return;
      state.seats = [];
      state.seatKey = '';
      const isAuth = err && err.auth;
      const prefix = err && err.rangeLabel ? ('时段 ' + err.rangeLabel + ' 查询失败：') : '查询失败：';
      showMapEmpty(isAuth ? '登录状态已失效，请重新添加账号' : (prefix + (err.message || '未知错误')), isAuth);
      renderSelected();
      toast((err && err.rangeLabel ? '时段 ' + err.rangeLabel + ' 查询失败：' : '') + (err.message || '查询空座失败'), 'error', 3800);
    } finally {
      if (seq === state.seatReqSeq) {
        state.loadingSeats = false;
        hideMapLoading();
      }
    }
  }

  function buildSeatSvg() {
    const layout = LAYOUT[String(state.floor)];
    if (!layout) return '';
    const b = layout.bounds;
    const parts = ['<svg id="seatSvg" viewBox="' + b[0] + ' ' + b[1] + ' ' + (b[2] - b[0]) + ' ' + (b[3] - b[1]) +
      '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="' + state.floor + 'F 座位图">'];
    parts.push('<image href="' + attr(layout.texture) + '" x="' + b[0] + '" y="' + b[1] + '" width="' + (b[2] - b[0]) + '" height="' + (b[3] - b[1]) + '" preserveAspectRatio="none" pointer-events="none"></image>');
    parts.push('<circle id="seatFocusRing" class="seat-focus-ring hidden" cx="0" cy="0" r="0"></circle>');
    state.seats.forEach(function (row) {
      const code = String(row.spaceCode || '').slice(2);
      const seat = layout.byCode[code];
      if (!seat) return;
      const x = seat[1], z = seat[2], w = seat[3], d = seat[4], rot = seat[5];
      const free = Number(row.spaceStatus) === 0;
      const selected = state.selected && String(state.selected.id) === String(row.id);
      const name = row.spaceName || code;
      const cls = 'seat ' + (free ? 'free' : 'busy') + (selected ? ' selected' : '');
      const rangeCount = row._rangeCount || state.ranges.length || 1;
      const freeCount = typeof row._freeRangeCount === 'number' ? row._freeRangeCount : (free ? rangeCount : 0);
      const tip = free
        ? (rangeCount > 1 ? '所选时段均可约' : '可预约')
        : (rangeCount > 1 ? (freeCount + '/' + rangeCount + ' 个时段可约') : '不可预约');
      parts.push('<g class="' + cls + '" data-id="' + attr(row.id) + '" data-code="' + attr(code) + '" data-name="' + attr(name) + '" data-status="' + (free ? '0' : '1') + '">' +
        '<rect x="' + (x - w / 2).toFixed(3) + '" y="' + (z - d / 2).toFixed(3) + '" width="' + w.toFixed(3) + '" height="' + d.toFixed(3) +
        '" rx="' + (Math.min(w, d) * 0.16).toFixed(3) + '" transform="rotate(' + rot + ' ' + x.toFixed(3) + ' ' + z.toFixed(3) + ')"></rect>' +
        '<text x="' + x.toFixed(3) + '" y="' + (z + Math.min(w, d) * 0.02).toFixed(3) + '" style="font-size:' + (Math.min(w, d) * 0.46).toFixed(3) + 'px">' + esc(name) + '</text>' +
        '<title>' + esc(name) + '号 · ' + tip + '</title></g>');
    });
    parts.push('</svg>');
    return parts.join('');
  }

  function renderSeatMap() {
    const host = $('#mapHost');
    if (!host) return;
    if (!state.seats.length) {
      host.innerHTML = '';
      return;
    }
    host.innerHTML = buildSeatSvg();
    if (!state.mapView || state.mapFloor !== state.floor) fitMap(false);
    applyMapView();
    updateLabelsClass();
    updateFocusRing();
    const free = state.seats.filter(function (s) { return Number(s.spaceStatus) === 0; }).length;
    const count = $('#mapCount');
    if (count) {
      count.textContent = (state.ranges.length > 1 ? state.ranges.length + ' 段可约 ' : '可约 ') + free + ' / ' + state.seats.length;
    }
    const alert = $('#mapAlert');
    if (alert) {
      if (free === 0) {
        alert.textContent = state.ranges.length > 1
          ? '所选 ' + state.ranges.length + ' 个时段没有共同可预约的座位，请调整时段或切换楼层。'
          : '当前时段没有可预约座位，请点击「预约时间」更换时段。';
        alert.classList.remove('hidden');
      } else {
        alert.classList.add('hidden');
      }
    }
    renderSeatPool();
    const layout = LAYOUT[String(state.floor)];
    const unmapped = state.seats.filter(function (row) {
      return !(layout && layout.byCode[String(row.spaceCode || '').slice(2)]);
    }).length;
    const tip = $('#unmappedTip');
    if (tip) {
      tip.textContent = unmapped
        ? ' 本楼层有 ' + unmapped + ' 个座位不在模型图中，可直接搜索座位号选择。'
        : '';
    }
    hideMapLoading();
  }

  function updateSeatClasses() {
    $$('#mapHost .seat').forEach(function (el) {
      const selected = state.selected && String(state.selected.id) === String(el.dataset.id);
      el.classList.toggle('selected', !!selected);
    });
    updateFocusRing();
  }

  function updateFocusRing() {
    const ring = $('#seatFocusRing');
    if (!ring) return;
    if (!state.selected) {
      ring.classList.add('hidden');
      return;
    }
    const layout = layoutOf();
    const seat = layout && layout.byCode[String(state.selected.spaceCode || '').slice(2)];
    if (!seat) {
      ring.classList.add('hidden');
      return;
    }
    const radius = Math.max(seat[3], seat[4]) * 1.55;
    ring.setAttribute('cx', seat[1].toFixed(3));
    ring.setAttribute('cy', seat[2].toFixed(3));
    ring.setAttribute('r', radius.toFixed(3));
    ring.classList.remove('hidden');
  }

  function renderSeatPool() {
    const list = $('#poolList');
    const count = $('#poolCount');
    const title = $('#poolTitle');
    if (!list) return;
    const rangeCount = state.ranges.length || 1;
    if (title) title.textContent = rangeCount > 1 ? rangeCount + ' 段均可约座位' : '当前可约座位';
    const free = state.seats.filter(function (s) { return Number(s.spaceStatus) === 0; });
    const sorted = free.slice().sort(function (a, b) {
      const na = parseFloat(a.spaceName);
      const nb = parseFloat(b.spaceName);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return String(a.spaceName || '').localeCompare(String(b.spaceName || ''), 'zh-CN');
    });
    if (count) {
      count.textContent = sorted.length + ' 个' +
        (state.selected ? ' · 已选 ' + (state.selected.spaceName || '') : '');
    }
    if (!sorted.length) {
      list.innerHTML = '<span class="pool-empty">没有所有时段都可约的座位</span>';
      return;
    }
    list.innerHTML = sorted.map(function (s) {
      const active = state.selected && String(state.selected.id) === String(s.id);
      return '<button class="pool-chip' + (active ? ' active' : '') + '" type="button" onclick="App.pickSeatFromPool(\'' +
        attr(String(s.id)) + '\')">' + esc(s.spaceName || '') + '</button>';
    }).join('');
  }

  function pickSeatFromPool(id) {
    if (state.selected && String(state.selected.id) === String(id)) return;
    selectSeat(id, true);
    const map = $('#mapWrap');
    if (map && map.scrollIntoView) {
      setTimeout(function () {
        map.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }

  function nearestSeatRowAt(clientX, clientY) {
    const svg = $('#seatSvg');
    const layout = layoutOf();
    if (!svg || !layout || !state.mapView) return null;
    let loc = null;
    try {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svg.getScreenCTM();
      if (ctm) loc = pt.matrixTransform(ctm.inverse());
    } catch (e) { loc = null; }
    if (!loc) return null;
    const rect = svg.getBoundingClientRect();
    const worldPerPx = state.mapView.w / Math.max(1, rect.width);
    const threshold = Math.min(2.2, Math.max(0.35, worldPerPx * 10));
    let best = null;
    let bestDist = threshold;
    state.seats.forEach(function (row) {
      const seat = layout.byCode[String(row.spaceCode || '').slice(2)];
      if (!seat) return;
      const dist = Math.hypot(seat[1] - loc.x, seat[2] - loc.y);
      if (dist < bestDist) {
        bestDist = dist;
        best = row;
      }
    });
    return best;
  }

  function selectSeat(id, fromSearch) {
    const row = state.seats.find(function (s) { return String(s.id) === String(id); });
    if (!row) return;
    if (Number(row.spaceStatus) !== 0) {
      const name = row.spaceName || '';
      if (state.ranges.length > 1) {
        const freeCount = typeof row._freeRangeCount === 'number' ? row._freeRangeCount : 0;
        toast('座位 ' + name + ' 仅 ' + freeCount + '/' + state.ranges.length + ' 个时段可约，请选择全时段可约座位', '', 2800);
      } else {
        toast('座位 ' + name + ' 已被预约，请选择其他座位', '', 2200);
      }
      return;
    }
    if (state.selected && String(state.selected.id) === String(row.id)) {
      state.selected = null;
    } else {
      state.selected = row;
    }
    updateSeatClasses();
    renderSelected();
    if (state.selected) {
      const layout = LAYOUT[String(state.floor)];
      const seat = layout && layout.byCode[String(row.spaceCode || '').slice(2)];
      if (seat) {
        focusSeat(seat);
      } else {
        toast('该座位不在楼层模型中，已直接选中', '', 2600);
      }
    }
  }

  function renderSelected() {
    const list = $('#selectedList');
    const btn = $('#btnConfirmBooking');
    if (list) {
      if (state.selected) {
        const name = state.selected.spaceName || String(state.selected.spaceCode || '').slice(2);
        const code = String(state.selected.spaceCode || '');
        list.innerHTML = '<span class="selected-chip">' + esc(name) +
          '<button type="button" onclick="App.clearSeat()" aria-label="取消选择">×</button></span>' +
          (code ? '<span class="tiny muted">code ' + esc(code) + '</span>' : '');
      } else {
        list.innerHTML = '<span class="selected-empty">还没有选择座位，点击地图上的空位</span>';
      }
    }
    if (btn) btn.disabled = !state.selected;
    renderSeatPool();
  }

  function clearSeat() {
    state.selected = null;
    updateSeatClasses();
    renderSelected();
  }

  function layoutOf(floor) { return LAYOUT[String(floor || state.floor)]; }

  function fitMap(paint) {
    stopMapAnim();
    const layout = layoutOf();
    if (!layout) return;
    const b = layout.bounds;
    const padX = (b[2] - b[0]) * 0.015;
    const padY = (b[3] - b[1]) * 0.015;
    state.mapView = {
      x: b[0] - padX,
      y: b[1] - padY,
      w: (b[2] - b[0]) + padX * 2,
      h: (b[3] - b[1]) + padY * 2
    };
    state.mapFloor = state.floor;
    if (paint !== false) applyMapView();
  }

  function clampView(view) {
    const layout = layoutOf();
    if (!layout) return view;
    const b = layout.bounds;
    const W = b[2] - b[0], H = b[3] - b[1];
    const minW = W / 14;
    const maxW = W * 1.15;
    view.w = Math.max(minW, Math.min(maxW, view.w));
    view.h = view.w * (H / W);
    const marginX = W * 0.08, marginY = H * 0.08;
    view.x = Math.max(b[0] - marginX, Math.min(b[2] - view.w + marginX, view.x));
    view.y = Math.max(b[1] - marginY, Math.min(b[3] - view.h + marginY, view.y));
    return view;
  }

  function applyMapView() {
    const svg = $('#seatSvg');
    if (!svg || !state.mapView) return;
    const v = state.mapView;
    svg.setAttribute('viewBox', v.x.toFixed(4) + ' ' + v.y.toFixed(4) + ' ' + v.w.toFixed(4) + ' ' + v.h.toFixed(4));
  }

  function zoomAt(factor, clientX, clientY) {
    stopMapAnim();
    const svg = $('#seatSvg');
    if (!svg || !state.mapView) return;
    const v = state.mapView;
    const rect = svg.getBoundingClientRect();
    let sx = clientX, sy = clientY;
    if (sx == null || sy == null) {
      sx = rect.left + rect.width / 2;
      sy = rect.top + rect.height / 2;
    }
    let loc = null;
    try {
      const pt = svg.createSVGPoint();
      pt.x = sx; pt.y = sy;
      const ctm = svg.getScreenCTM();
      if (ctm) loc = pt.matrixTransform(ctm.inverse());
    } catch (e) { loc = null; }
    if (!loc) {
      loc = {
        x: v.x + (sx - rect.left) / Math.max(1, rect.width) * v.w,
        y: v.y + (sy - rect.top) / Math.max(1, rect.height) * v.h
      };
    }
    const newW = v.w / factor;
    if (newW < (layoutOf().bounds[2] - layoutOf().bounds[0]) / 14 && factor < 1) return;
    if (newW > (layoutOf().bounds[2] - layoutOf().bounds[0]) * 1.15 && factor > 1) return;
    const ratio = newW / v.w;
    const next = {
      x: loc.x - (loc.x - v.x) * ratio,
      y: loc.y - (loc.y - v.y) * ratio,
      w: newW,
      h: v.h * ratio
    };
    state.mapView = clampView(next);
    applyMapView();
  }

  function panFrom(startView, dx, dy) {
    stopMapAnim();
    const svg = $('#seatSvg');
    if (!svg || !startView) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const next = {
      x: startView.x - dx * startView.w / rect.width,
      y: startView.y - dy * startView.h / rect.height,
      w: startView.w,
      h: startView.h
    };
    state.mapView = clampView(next);
    applyMapView();
  }

  let mapAnimFrame = null;

  function stopMapAnim() {
    if (mapAnimFrame) {
      cancelAnimationFrame(mapAnimFrame);
      mapAnimFrame = null;
    }
  }

  function animateToView(target, duration) {
    const from = state.mapView ? Object.assign({}, state.mapView) : null;
    if (!from) {
      state.mapView = target;
      applyMapView();
      return;
    }
    stopMapAnim();
    const start = performance.now();
    const ms = duration || 280;
    function step(now) {
      const p = Math.min(1, (now - start) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      state.mapView = {
        x: from.x + (target.x - from.x) * e,
        y: from.y + (target.y - from.y) * e,
        w: from.w + (target.w - from.w) * e,
        h: from.h + (target.h - from.h) * e
      };
      applyMapView();
      if (p < 1) mapAnimFrame = requestAnimationFrame(step);
      else mapAnimFrame = null;
    }
    mapAnimFrame = requestAnimationFrame(step);
  }

  function focusSeat(seat) {
    const layout = layoutOf();
    if (!layout) return;
    const b = layout.bounds;
    const W = b[2] - b[0], H = b[3] - b[1];
    // 约等于从全览视图连点两次「+」：1.45² ≈ 2.1 倍
    const currentW = state.mapView ? state.mapView.w : W;
    const w = Math.max(W / 14, Math.min(currentW, W / 2.1));
    const h = w * (H / W);
    const target = clampView({
      x: seat[1] - w / 2,
      y: seat[2] - h / 2,
      w: w,
      h: h
    });
    state.mapFloor = state.floor;
    animateToView(target, 300);
  }

  function updateLabelsClass() {
    const svg = $('#seatSvg');
    if (!svg) return;
    svg.classList.toggle('show-labels', !!state.showLabels);
    const btn = $('#btnLabels');
    if (btn) btn.classList.toggle('on', !!state.showLabels);
  }

  function bindMap() {
    const wrap = $('#mapWrap');
    if (!wrap) return;
    let pointers = new Map();
    let startView = null;
    let startPoint = null;
    let moved = false;
    let pinchDist = 0;
    let downSeat = null;
    let pointerType = 'mouse';

    wrap.addEventListener('wheel', function (e) {
      e.preventDefault();
      stopMapAnim();
      zoomAt(e.deltaY < 0 ? 1.16 : 1 / 1.16, e.clientX, e.clientY);
    }, { passive: false });

    wrap.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('.map-controls')) return;
      stopMapAnim();
      if (e.button !== undefined && e.button !== 0) return;
      pointerType = e.pointerType || 'mouse';
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { wrap.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (pointers.size === 1) {
        startView = state.mapView ? Object.assign({}, state.mapView) : null;
        startPoint = { x: e.clientX, y: e.clientY };
        moved = false;
        downSeat = (e.target.closest && e.target.closest('.seat')) || null;
      } else if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        moved = true;
        downSeat = null;
      }
    });

    wrap.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        if (pinchDist > 0 && dist > 0) zoomAt(dist / pinchDist, mid.x, mid.y);
        pinchDist = dist;
        downSeat = null;
      } else if (pointers.size === 1 && startView && startPoint) {
        const dx = e.clientX - startPoint.x;
        const dy = e.clientY - startPoint.y;
        // 触屏手指点击会有轻微抖动，阈值放宽；拖动地图则不触发选座
        const threshold = pointerType === 'touch' ? 8 : 4;
        if (!moved && Math.hypot(dx, dy) > threshold) {
          moved = true;
          downSeat = null;
        }
        if (moved) panFrom(startView, dx, dy);
      }
    });

    function finishPointer(e, cancelled) {
      const seatEl = downSeat;
      const wasMoved = moved;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchDist = 0;
      if (pointers.size === 0) {
        // 关键：pointer capture 后 click 的 target 会变成容器，
        // 所以在这里用 pointerdown 捕获的座位 + 指针位置判定是否点击。
        if (!cancelled && !wasMoved) {
          let handled = false;
          if (seatEl) {
            const rectEl = seatEl.querySelector('rect') || seatEl;
            const r = rectEl.getBoundingClientRect();
            const pad = 2;
            const inside = e.clientX >= r.left - pad && e.clientX <= r.right + pad &&
              e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
            if (inside) {
              selectSeat(seatEl.dataset.id, false);
              handled = true;
            }
          }
          // 座位在手机上很小，点到附近也算选中最近的座位
          if (!handled) {
            const nearest = nearestSeatRowAt(e.clientX, e.clientY);
            if (nearest) selectSeat(nearest.id, false);
          }
        }
        startView = null;
        startPoint = null;
        moved = false;
        downSeat = null;
      }
    }
    wrap.addEventListener('pointerup', function (e) { finishPointer(e, false); });
    wrap.addEventListener('pointercancel', function (e) { finishPointer(e, true); });
  }

  function openSeatList() {
    const free = state.seats.filter(function (s) { return Number(s.spaceStatus) === 0; });
    if (!free.length) {
      toast('当前时段没有可预约座位，请点击「预约时间」更换时段', '', 3000);
      return;
    }
    const sorted = free.slice().sort(function (a, b) {
      const na = parseFloat(a.spaceName);
      const nb = parseFloat(b.spaceName);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return String(a.spaceName || '').localeCompare(String(b.spaceName || ''), 'zh-CN');
    });
    const chips = sorted.map(function (s) {
      const selected = state.selected && String(state.selected.id) === String(s.id);
      return '<button class="seat-pick' + (selected ? ' active' : '') + '" type="button" onclick="App.pickSeatFromList(\'' + attr(String(s.id)) + '\')">' +
        esc(s.spaceName || '') + '</button>';
    }).join('');
    showSheet(
      '<div class="grabber"></div>' +
      '<div class="sheet-head"><div class="sheet-title">选择座位</div>' +
      '<button class="sheet-close" type="button" onclick="App.closeSheet()" aria-label="关闭">×</button></div>' +
      '<div class="sheet-body"><p class="slot-tip">' +
      (state.ranges.length > 1 ? '所选 ' + state.ranges.length + ' 个时段均可约' : '当前可预约') +
      ' <b>' + free.length + '</b> 个座位，点击座位号选中</p>' +
      '<div class="seat-pick-grid">' + chips + '</div></div>',
      'bottom', 'seatlist'
    );
  }

  function pickSeatFromList(id) {
    closeSheet();
    if (state.selected && String(state.selected.id) === String(id)) return;
    selectSeat(id, true);
  }

  function searchSeat() {
    const input = $('#seatSearch');
    const q = (input && input.value || '').trim();
    if (!q) { toast('请输入座位号'); return; }
    // 优先按界面上显示的座位号匹配；code/id 仅作为兜底，避免「搜 844 命中 code 5A844」的歧义
    const row = state.seats.find(function (s) { return String(s.spaceName) === q; }) ||
      state.seats.find(function (s) { return String(s.id) === q; }) ||
      state.seats.find(function (s) {
        return String(s.spaceCode || '') === q || String(s.spaceCode || '').slice(2) === q;
      });
    if (!row) {
      toast('当前时段没有找到座位 ' + q);
      return;
    }
    if (Number(row.spaceStatus) !== 0) {
      if (state.ranges.length > 1) {
        const freeCount = typeof row._freeRangeCount === 'number' ? row._freeRangeCount : 0;
        toast('座位 ' + (row.spaceName || q) + ' 仅 ' + freeCount + '/' + state.ranges.length + ' 个时段可约', '', 2800);
      } else {
        toast('座位 ' + q + ' 已被预约', '', 2200);
      }
      return;
    }
    selectSeat(row.id, true);
    const layout = layoutOf();
    const seat = layout && layout.byCode[String(row.spaceCode || '').slice(2)];
    if (!seat) toast('该座位不在楼层模型中，已直接选中', '', 2600);
    else toast('已定位到座位 ' + (row.spaceName || q), 'success', 1800);
  }

  function retrySeats() {
    ensureSeats(true);
  }

  // ---------------------------------------------------------------- time picker

  function slotList() {
    const list = [];
    for (let m = 8 * 60; m <= 22 * 60 + 30; m += 30) list.push(m);
    return list;
  }

  function isSlotPast(date, time) {
    const now = new Date();
    const d = new Date(String(date) + 'T' + String(time) + ':00');
    return d.getTime() <= now.getTime();
  }

  function openTimeSheet() {
    state.tp = {
      date: state.date,
      ranges: sortRanges(state.ranges),
      anchor: null
    };
    showSheet(timeSheetHtml(), 'bottom', 'time');
  }

  function paintTimeSheet() {
    if (state.sheetMode !== 'time') return;
    const sheet = $('#sheet');
    if (!sheet) return;
    const top = sheet.scrollTop;
    sheet.innerHTML = timeSheetHtml();
    sheet.scrollTop = top;
  }

  function timeSheetHtml() {
    const tp = state.tp || { date: state.date, ranges: sortRanges(state.ranges), anchor: null };
    const days = [];
    for (let i = 0; i < 7; i += 1) {
      const d = addDays(todayISO(), i);
      const active = d === tp.date;
      days.push('<button class="date-item' + (active ? ' active' : '') + '" type="button" onclick="App.pickDate(\'' + d + '\')">' +
        '<span class="w">' + weekdayShort(d) + '</span><span class="d">' + d.slice(8, 10) + '</span></button>');
    }
    const ranges = sortRanges(tp.ranges);
    const slots = slotList().map(function (mins) {
      const t = minsTime(mins);
      const inRange = ranges.some(function (r) {
        return mins >= timeMins(r.begin) && mins <= timeMins(r.end);
      });
      const isAnchor = tp.anchor === t;
      const past = isSlotPast(tp.date, t);
      let cls = 'slot';
      if (past) cls += ' unactive';
      if (inRange) cls += ' active';
      if (isAnchor) cls += ' anchor';
      return '<button class="' + cls + '" type="button" onclick="App.pickSlot(\'' + t + '\')">' + slotTimeText(mins) + '</button>';
    }).join('');
    const chips = ranges.length
      ? ranges.map(function (r, i) {
        return '<span class="range-edit-chip">' + esc(rangeLabel(r)) +
          '<button type="button" onclick="App.removeRange(' + i + ')" aria-label="移除时段">×</button></span>';
      }).join('')
      : '<span class="pool-empty">尚未选择时段</span>';
    let rangeHint = '请选择开始和结束时间（单段最长 4 小时，最多 ' + MAX_RANGES + ' 段）';
    if (tp.anchor) {
      rangeHint = '已选开始 <b>' + timeDisplay(tp.anchor) + '</b>，请再点结束时间';
    } else if (ranges.length) {
      rangeHint = '已选 <b>' + ranges.length + '</b> 段（共 ' + totalRangeHours(ranges) + ' 小时），' +
        (ranges.length >= MAX_RANGES ? '已达上限' : '可继续添加');
    }
    return '<div class="grabber"></div>' +
      '<div class="sheet-head"><div class="sheet-title">选择预约时间</div>' +
      '<button class="sheet-close" type="button" onclick="App.closeSheet()" aria-label="关闭">×</button></div>' +
      '<div class="sheet-body">' +
      '<div class="date-strip">' + days.join('') + '</div>' +
      '<div class="range-edit-head"><span>已选时段</span><span class="tiny muted">最多 ' + MAX_RANGES + ' 段</span></div>' +
      '<div class="range-edit-list">' + chips + '</div>' +
      '<button class="preset-btn" type="button" onclick="App.applyDayPreset()">一天三段：9–13 / 13:30–17:30 / 18–22</button>' +
      '<p class="slot-tip">预约时间 <b>（灰色时间段无法预约）</b></p>' +
      '<div class="slot-grid">' + slots + '</div>' +
      '<div class="slot-range">' + rangeHint + '</div>' +
      '<div class="sheet-actions">' +
      '<button class="btn ghost" type="button" onclick="App.clearTimePick()">清空</button>' +
      '<button class="btn primary" type="button" onclick="App.confirmTimePick()">确定</button>' +
      '</div></div>';
  }

  function pickDate(date) {
    if (!state.tp) return;
    state.tp.date = date;
    const before = state.tp.ranges.length;
    state.tp.ranges = state.tp.ranges.filter(function (r) { return !rangeIsPast(date, r); });
    state.tp.anchor = null;
    if (state.tp.ranges.length < before) toast('已移除该日期已开始的时段');
    paintTimeSheet();
  }

  function pickSlot(time) {
    const tp = state.tp;
    if (!tp) return;
    if (isSlotPast(tp.date, time)) {
      toast('该时间段不可预约');
      return;
    }
    // 端点允许作为相邻时段的边界（如 08:00–09:00 接 09:00–13:00），
    // 只有落在时段内部才直接拦截；真正重叠交给 rangesConflict 判断。
    const inExisting = tp.ranges.some(function (r) {
      return timeMins(time) > timeMins(r.begin) && timeMins(time) < timeMins(r.end);
    });
    if (inExisting) {
      toast('该时间已在已选时段内，点上方 × 可删除');
      return;
    }
    if (!tp.anchor) {
      if (tp.ranges.length >= MAX_RANGES) {
        toast('最多选择 ' + MAX_RANGES + ' 个时段');
        return;
      }
      tp.anchor = time;
      paintTimeSheet();
      return;
    }
    if (time === tp.anchor) {
      toast('请选择不同时间点');
      return;
    }
    const a = timeMins(tp.anchor);
    const b = timeMins(time);
    const candidate = {
      begin: a < b ? tp.anchor : time,
      end: a < b ? time : tp.anchor
    };
    if (timeMins(candidate.end) - timeMins(candidate.begin) > MAX_RANGE_MINUTES) {
      toast('单段预约最长不得超过 4 小时');
      return;
    }
    if (rangesConflict(tp.ranges, candidate)) {
      toast('与已选时段重叠，请删除重叠时段或重新选择');
      return;
    }
    tp.ranges.push(candidate);
    tp.ranges = sortRanges(tp.ranges);
    tp.anchor = null;
    paintTimeSheet();
  }

  function removeRange(index) {
    if (!state.tp) return;
    state.tp.ranges.splice(index, 1);
    state.tp.anchor = null;
    paintTimeSheet();
  }

  function clearTimePick() {
    if (!state.tp) return;
    state.tp.ranges = [];
    state.tp.anchor = null;
    paintTimeSheet();
  }

  function applyDayPreset() {
    const tp = state.tp;
    if (!tp) return;
    let switched = false;
    const hasPast = DAY_PRESET.some(function (r) { return rangeIsPast(tp.date, r); });
    if (hasPast) {
      tp.date = addDays(todayISO(), 1);
      switched = true;
    }
    tp.ranges = DAY_PRESET.map(cloneRange);
    tp.anchor = null;
    paintTimeSheet();
    toast(switched
      ? '今天这些时段已开始，已切到明天并填入三段'
      : '已填入一天三段，可逐段微调', 'success', 2600);
  }

  function confirmTimePick() {
    const tp = state.tp;
    if (!tp) return;
    if (tp.anchor) {
      toast('请选择结束时间完成当前时段');
      return;
    }
    if (!tp.ranges.length) {
      toast('请至少选择一个预约时段');
      return;
    }
    const ranges = sortRanges(tp.ranges);
    for (let i = 0; i < ranges.length; i += 1) {
      const r = ranges[i];
      if (timeMins(r.end) - timeMins(r.begin) <= 0) {
        toast('时段 ' + rangeLabel(r) + ' 不合法');
        return;
      }
      if (timeMins(r.end) - timeMins(r.begin) > MAX_RANGE_MINUTES) {
        toast('单段预约最长不得超过 4 小时');
        return;
      }
      if (isSlotPast(tp.date, r.begin)) {
        toast('时段 ' + rangeLabel(r) + ' 已开始，请重新选择');
        return;
      }
      if (i > 0 && rangesOverlap(ranges[i - 1], r)) {
        toast('时段不能重叠，请调整');
        return;
      }
    }
    const changed = state.date !== tp.date || rangesKey(state.ranges) !== rangesKey(ranges);
    state.date = tp.date;
    state.ranges = ranges;
    state.selected = null;
    state.seats = [];
    state.seatKey = '';
    state.mapView = null;
    closeSheet();
    if (state.view === 'booking') {
      render();
      if (changed) toast('时段已更新，请选择全时段可约的座位', '', 2600);
      ensureSeats(true);
    }
  }

  // ---------------------------------------------------------------- confirm / success

  function selectedSeatName() {
    if (!state.selected) return '';
    return state.selected.spaceName || String(state.selected.spaceCode || '').slice(2);
  }

  function confirmBooking() {
    if (!state.account) {
      toast('请先添加账号');
      App.openAccountSheet();
      return;
    }
    if (!state.selected) {
      toast('请先选择座位');
      return;
    }
    const ranges = sortRanges(state.ranges);
    const seat = selectedSeatName();
    const rows = [
      ['预约时间', dateCN(state.date)],
      ['星期', weekdayCN(state.date)]
    ];
    if (ranges.length === 1) {
      rows.push(['开始时间', timeDisplay(ranges[0].begin)]);
      rows.push(['结束时间', timeDisplay(ranges[0].end)]);
    } else {
      ranges.forEach(function (r, i) {
        rows.push(['时段 ' + (i + 1), rangeLabel(r)]);
      });
      rows.push(['合计', ranges.length + ' 段 · ' + totalRangeHours(ranges) + ' 小时']);
    }
    rows.push(['地点', '学习中心']);
    rows.push(['楼层', state.floor + 'F']);
    rows.push(['座位', seat]);
    const rowsHtml = rows.map(function (row) {
      return '<li class="confirm-row"><span class="k">' + esc(row[0]) + '</span><span class="v' + (row[0] === '座位' ? ' red' : '') + '">' + esc(row[1]) + '</span></li>';
    }).join('');
    const btnText = ranges.length > 1 ? '确认预约（' + ranges.length + ' 段）' : '确认预约';
    showModal(
      '<div class="grabber"></div>' +
      '<div class="sheet-head"><div class="sheet-title">请确认预约信息' + (ranges.length > 1 ? '（' + ranges.length + ' 段）' : '') + '</div>' +
      '<button class="sheet-close" type="button" onclick="App.closeSheet()" aria-label="关闭">×</button></div>' +
      '<div class="sheet-body"><div class="confirm-card"><ul class="confirm-list">' + rowsHtml + '</ul>' +
      '<div class="confirm-actions">' +
      '<button class="btn ghost" type="button" onclick="App.closeSheet()">返回</button>' +
      '<button class="btn primary" type="button" id="bookConfirmBtn" onclick="App.doBook()">' + esc(btnText) + '</button>' +
      '</div></div></div>',
      'confirm'
    );
  }

  async function doBook() {
    if (state.busy || !state.selected) return;
    const ranges = sortRanges(state.ranges);
    if (!ranges.length) {
      toast('请先选择预约时段');
      return;
    }
    state.busy = true;
    const btn = $('#bookConfirmBtn');
    if (btn) { btn.disabled = true; btn.textContent = '提交中…（1/' + ranges.length + '）'; }
    const order = {
      date: state.date,
      floor: state.floor,
      seat: selectedSeatName(),
      spaceCode: state.selected.spaceCode || '',
      id: state.selected.id,
      ranges: []
    };
    const done = [];
    try {
      for (let i = 0; i < ranges.length; i += 1) {
        if (btn) btn.textContent = '提交中…（' + (i + 1) + '/' + ranges.length + '）';
        const res = await api('/ibs/spaceAppoint/app/addSpaceAppoint', {
          spaceId: String(state.selected.id),
          beginTime: ranges[i].begin,
          endTime: ranges[i].end,
          date: state.date
        }, null, { timeout: 40000 });
        if (String(res.code) !== '0') {
          const err = new Error(res.msg || '预约失败');
          err.done = done.slice();
          err.range = ranges[i];
          throw err;
        }
        done.push(cloneRange(ranges[i]));
      }
      order.ranges = done;
      state.lastOrder = order;
      state.busy = false;
      state.seats = [];
      state.seatKey = '';
      state.selected = null;
      state.myLoadedAt = 0;
      state.homeLoadedAt = 0;
      closeSheet();
      App.go('success');
    } catch (err) {
      state.busy = false;
      closeSheet();
      const doneCount = (err && err.done && err.done.length) || 0;
      if (err && err.auth) {
        toast(doneCount
          ? '已成功 ' + doneCount + '/' + ranges.length + ' 段，但登录状态失效，请重新添加账号后核对'
          : '登录状态已失效，请重新添加账号', 'error', 5000);
        App.openAccountSheet();
      } else {
        if (doneCount) {
          toast('已成功 ' + doneCount + '/' + ranges.length + ' 段；第 ' + (doneCount + 1) + ' 段（' +
            rangeLabel(err.range || ranges[doneCount]) + '）失败：' + (err.message || '未知错误') +
            '。请到「我的预约」核对', 'error', 7000);
        } else {
          toast('预约失败：' + (err.message || '未知错误'), 'error', 4200);
        }
        state.myLoadedAt = 0;
        state.homeLoadedAt = 0;
        ensureSeats(true);
      }
    }
  }

  function successTpl() {
    const o = state.lastOrder;
    const ranges = o ? (o.ranges && o.ranges.length ? sortRanges(o.ranges) : [{ begin: o.begin, end: o.end }]) : [];
    let summary = '';
    if (o) {
      const rangeLines = ranges.map(function (r, i) {
        const key = ranges.length > 1 ? '时段 ' + (i + 1) : '时间段';
        return '<div class="line"><span class="k">' + key + '</span><span class="v">' + esc(rangeLabel(r)) + '</span></div>';
      }).join('');
      summary = '<div class="success-summary">' +
        '<div class="line"><span class="k">预约时间</span><span class="v">' + esc(dateCN(o.date)) + ' ' + esc(weekdayCN(o.date)) + '</span></div>' +
        rangeLines +
        '<div class="line"><span class="k">地点</span><span class="v">学习中心 · ' + o.floor + 'F · 座位 ' + esc(o.seat) + '</span></div>' +
        '</div>';
    }
    return '<header class="topbar">' +
      '<div class="topbar-side"></div><div class="topbar-title">预约结果</div>' +
      '<div class="topbar-side right"><button class="topbar-action" type="button" onclick="App.go(\'home\')">首页</button></div></header>' +
      '<div class="success-page">' +
      '<div class="success-check">✓</div>' +
      '<h1>操作成功</h1>' +
      '<p>' + (o && ranges.length ? '已提交 ' + ranges.length + ' 段预约 · ' : '') +
      '审核通过将会有短信通知您<br>您也可以前往「我的预约」查看预约审核进度</p>' +
      summary +
      '<div class="success-actions">' +
      '<button class="btn ghost" type="button" onclick="App.go(\'home\')">返回首页</button>' +
      '<button class="btn primary" type="button" onclick="App.go(\'my\')">我的预约</button>' +
      '</div></div>';
  }

  // ---------------------------------------------------------------- my appointments

  function statusInfo(item) {
    const code = Number(item.auditStatus);
    if (code === 0) return { label: '审核中', cls: 's0', dot: '#f08c00' };
    if (code === 1) return { label: '审核不通过', cls: 's1', dot: '#d42a39' };
    if (code === 2) return { label: item.sign ? '已签到' : '可签到', cls: 's2', dot: '#18a058' };
    if (code === 3) return { label: '已取消', cls: 's3', dot: '#9aa0a8' };
    if (code === 4) return { label: '已失效', cls: 's4', dot: '#9aa0a8' };
    return { label: '待处理', cls: 's0', dot: '#f08c00' };
  }

  function canCancelAppointment(item) {
    const code = Number(item.auditStatus);
    if (code === 0) return true;
    if (code !== 2 || item.sign) return false;
    const start = new Date(String(item.date) + 'T' + String(item.beginTime || '00:00') + ':00').getTime();
    // 与 App 一致：临近开始 30 分钟内不再提供取消入口
    return Number.isFinite(start) && Date.now() < start - 30 * 60 * 1000;
  }

  function canSignInAppointment(item) {
    return Number(item.auditStatus) === 2 && !item.sign;
  }

  function myTpl() {
    const filters = STATUS_FILTERS.map(function (f) {
      return '<button class="my-tab' + (state.myFilter === f.key ? ' active' : '') + '" type="button" onclick="App.setMyFilter(\'' + f.key + '\')">' + f.name + '</button>';
    }).join('');
    return '<header class="topbar">' +
      '<div class="topbar-side"><button class="icon-btn" type="button" onclick="App.go(\'home\')" aria-label="返回首页">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.7 12 3l9 7.7"/><path d="M5.5 9.5V21h13V9.5"/></svg></button></div>' +
      '<div class="topbar-title">我的预约</div>' +
      '<div class="topbar-side right"><button class="icon-btn" type="button" onclick="App.refreshMy()" aria-label="刷新">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5v6h-6"/></svg></button></div></header>' +
      '<div class="my-tabs">' + filters + '</div>' +
      '<div id="myList">' + myListHtml() + '</div>';
  }

  function myListHtml() {
    if (!state.account) {
      return '<div class="empty" style="padding-top:70px"><div class="big">👤</div>请先添加账号' +
        '<div style="margin-top:14px"><button class="btn small soft" type="button" onclick="App.openAccountSheet()">添加账号</button></div></div>';
    }
    if (state.myLoading && !state.myAppoints.length) {
      return '<div class="empty" style="padding-top:70px">正在加载预约记录…</div>';
    }
    if (state.myError && !state.myAppoints.length) {
      return '<div class="empty" style="padding-top:70px">' + esc(state.myError) +
        '<div style="margin-top:14px"><button class="btn small soft" type="button" onclick="App.refreshMy()">重试</button></div></div>';
    }
    if (!state.myAppoints.length) {
      return '<div class="empty" style="padding-top:70px"><div class="big">🗓️</div>暂无预约记录' +
        '<div style="margin-top:14px"><button class="btn small soft" type="button" onclick="App.go(\'station\')">去预约</button></div></div>';
    }
    const cards = state.myAppoints.map(function (item) {
      const st = statusInfo(item);
      const canCancel = canCancelAppointment(item);
      const canSignIn = canSignInAppointment(item);
      const seatName = item.spaceName || '';
      const actions = (canSignIn
        ? '<button class="appt-sign" type="button" onclick="App.signInAppointment(' + Number(item.id) + ', \'' + attr(seatName) + '\')">签到</button>'
        : '') +
        (canCancel
          ? '<button class="appt-cancel" type="button" onclick="App.cancelAppointment(' + Number(item.id) + ', \'' + attr(seatName) + '\')">取消预约</button>'
          : '');
      return '<div class="appt-card">' +
        '<div class="appt-top"><div class="appt-date">' + esc(monthDay(item.date)) +
        '<small>' + esc(weekdayShort(item.date)) + '</small></div>' +
        '<span class="status ' + st.cls + '">' + esc(st.label) + '</span></div>' +
        '<div class="appt-body">' +
        '<div class="appt-line"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg><b>' + esc(timeDisplay(item.beginTime)) + ' – ' + esc(timeDisplay(item.endTime)) + '</b></div>' +
        '<div class="appt-line"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11Z"/><circle cx="12" cy="10" r="2.5"/></svg>' +
        esc(item.regionName || '学习中心') + ' · ' + esc(item.floor) + 'F' + (seatName ? ' · 座位 <b>' + esc(seatName) + '</b>' : '') + '</div>' +
        '</div>' +
        '<div class="appt-foot"><span class="people">预约人：' + esc(item.userName || (state.account && state.account.userName) || '—') + '</span>' +
        (actions ? '<div class="appt-actions">' + actions + '</div>' : '') +
        '</div></div>';
    }).join('');
    const more = state.myAppoints.length < state.myTotal
      ? '<div class="load-more"><button class="btn small ghost" type="button" onclick="App.loadMoreMy()">加载更多（' + state.myAppoints.length + '/' + state.myTotal + '）</button></div>'
      : '<div class="load-more tiny muted">共 ' + state.myTotal + ' 条记录</div>';
    return cards + more;
  }

  async function loadMy(reset) {
    if (!state.account) {
      state.myAppoints = [];
      state.myLoadedAt = Date.now();
      if (state.view === 'my') render();
      return;
    }
    if (state.myLoading) return;
    state.myLoading = true;
    state.myError = '';
    if (reset) {
      state.myAppoints = [];
      state.myPage = 1;
    }
    if (state.view === 'my') {
      const list = $('#myList');
      if (list) list.innerHTML = myListHtml();
    }
    const page = reset ? 1 : state.myPage + 1;
    try {
      const res = await api('/ibs/spaceAppoint/app/queryMyAppoint', {
        currentPage: page,
        pageSize: 20,
        auditStatus: state.myFilter,
        spaceName: ''
      });
      if (String(res.code) !== '0') throw new Error(res.msg || '加载预约失败');
      const list = res.dataList || [];
      state.myAppoints = reset ? list : state.myAppoints.concat(list);
      state.myPage = page;
      state.myTotal = Number(res.total || state.myAppoints.length || 0);
      state.myLoadedAt = Date.now();
    } catch (err) {
      state.myError = err.message || '加载预约失败';
      if (err && err.auth) state.myError = '登录状态已失效，请重新添加账号';
    } finally {
      state.myLoading = false;
      if (state.view === 'my') render();
    }
  }

  function setMyFilter(key) {
    state.myFilter = key;
    state.myLoadedAt = 0;
    loadMy(true);
    render();
  }

  function refreshMy() {
    state.myLoadedAt = 0;
    loadMy(true);
    toast('正在刷新…', '', 1200);
  }

  function loadMoreMy() {
    loadMy(false);
  }

  function cancelAppointment(id, seatName) {
    confirmModal('取消预约', '确定取消 ' + (seatName ? '座位 ' + esc(seatName) + ' 的' : '这条') + '预约吗？取消后名额会释放。', '确定取消', async function () {
      closeSheet();
      try {
        const res = await api('/ibs/spaceAppoint/app/revocationAppointApp', { id: id });
        if (String(res.code) !== '0') throw new Error(res.msg || '取消失败');
        state.myLoadedAt = 0;
        state.homeLoadedAt = 0;
        toast('已取消预约', 'success');
        loadMy(true);
      } catch (err) {
        toast('取消失败：' + (err.message || '未知错误'), 'error', 3200);
      }
    });
  }

  function signInAppointment(id, seatName) {
    confirmModal(
      '扫码签到',
      '确定为座位 <b>' + esc(seatName || '') + '</b> 签到吗？<br>' +
      '<span class="tiny muted">等同于在门口扫码签到，签到后状态会变为「已签到」。</span>',
      '确认签到',
      async function () {
        closeSheet();
        try {
          const res = await api('/ibs/station/app/signIn', { id: String(id) }, null, { timeout: 30000 });
          if (String(res.code) !== '0') throw new Error(res.msg || '签到失败');
          const item = state.myAppoints.find(function (x) { return String(x.id) === String(id); });
          if (item) item.sign = true;
          state.myLoadedAt = 0;
          state.homeLoadedAt = 0;
          toast('签到成功', 'success', 3000);
          render();
          loadMy(true);
        } catch (err) {
          if (err && err.auth) {
            toast('登录状态已失效，请重新添加账号', 'error', 3600);
            App.openAccountSheet();
          } else {
            toast('签到失败：' + (err.message || '未知错误'), 'error', 4000);
          }
        }
      }
    );
  }

  // ---------------------------------------------------------------- accounts

  function currentAppBaseUrl() {
    return location.href.split(/[?#]/)[0];
  }

  function buildBookmarkletCode() {
    const target = JSON.stringify(currentAppBaseUrl() + '#token=');
    return (
      'javascript:(function(){' +
      'var u=/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;' +
      'var m=location.href.match(/[?&#]token=([0-9a-fA-F-]{20,})/);' +
      'var t=m&&m[1];' +
      "function s(o){if(!o)return'';var f='';for(var i=0;i<o.length;i++){var k=o.key(i),v=String(o.getItem(k)||''),x=v.match(u);if(x){if(/token/i.test(k))return x[0];if(!f)f=x[0];}}return f;}" +
      't=t||s(window.localStorage)||s(window.sessionStorage)||(document.cookie.match(u)||[])[0];' +
      "if(!t){alert('未在当前页面检测到 Token，请先完成福大统一身份认证跳转至学习中心后再点击此书签。');return;}" +
      'location.href=' + target + '+encodeURIComponent(t);' +
      '})();'
    );
  }

  function serverStatusInfo() {
    if (state.serverOk === true) {
      return {
        cls: 'ok',
        text: IS_LOCAL_HOST
          ? '本地服务已连接 · 支持官网登录与账密直登'
          : '无状态服务在线 · 浏览器直连，服务端零存储'
      };
    }
    if (state.serverOk === false) {
      return {
        cls: 'ok',
        text: '纯前端直连模式 · 仅本机浏览器存储'
      };
    }
    return { cls: '', text: '运行模式检测中…' };
  }

  function serverStatusHtml() {
    const info = serverStatusInfo();
    return '<div class="server-line"><span class="state"><span class="server-dot ' + info.cls + '" id="serverDot"></span>' +
      '<span id="serverText">' + info.text + '</span></span>' +
      '<button class="btn small ghost" type="button" onclick="App.checkServer(true)">刷新</button></div>';
  }

  function accountsHtml() {
    if (!state.accounts.length) {
      return '<div class="empty" style="padding:14px 0 18px">还没有账号，添加后即可查询和预约</div>';
    }
    return state.accounts.map(function (a) {
      const active = a.id === state.activeId;
      return '<div class="acc-row' + (active ? ' active' : '') + '">' +
        '<div class="avatar">' + esc(initials(a.userName || a.name)) + '</div>' +
        '<div class="acc-meta"><div class="acc-name">' + esc(a.userName || a.name) +
        (active ? '<span class="acc-badge">当前</span>' : '') + '</div>' +
        '<div class="acc-token">' + esc(a.userId || '—') + ' · ' + esc(maskToken(a.token)) + '</div></div>' +
        '<div class="acc-actions">' +
        (active ? '' : '<button type="button" onclick="App.setActiveAccount(\'' + attr(a.id) + '\')">使用</button>') +
        '<button class="danger" type="button" onclick="App.deleteAccount(\'' + attr(a.id) + '\')">删除</button>' +
        '</div></div>';
    }).join('');
  }

  function accountSheetHtml() {
    const mode = state.accountMode;
    const bookmarklet = buildBookmarkletCode();
    const tokenForm =
      '<div id="tokenForm" class="' + (mode === 'token' ? '' : 'hidden') + '">' +
      '<div class="sso-guide">' +
      '<div class="sso-step"><span class="sso-num">1</span><div>点击下方按钮前往<b>福大官方统一身份认证</b>登录（密码只在学校官网输入，本站零接触，支持验证码与二次认证）。</div></div>' +
      '<div class="sso-btn-row">' +
      '<a class="sso-open-btn" href="' + attr(FZU_SSO_AUTH_URL) + '" target="_blank" rel="noopener noreferrer">官网登录 ↗</a>' +
      '<a class="sso-open-btn alt" href="' + attr(FZU_SSO_RENEW_URL) + '" target="_blank" rel="noopener noreferrer">切换其他账号 ↗</a>' +
      '</div>' +
      '<p class="sso-sub-tip">添加第 2 个及以上账号请点「切换其他账号」强制重登；若浏览器仍自动跳转旧账号，可先<a href="' + attr(FZU_SSO_LOGOUT_URL) + '" target="_blank" rel="noopener noreferrer">退出福大当前登录态</a>或用无痕窗口登录。</p>' +
      '<div class="sso-step" style="margin-top:10px"><span class="sso-num">2</span><div>登录跳转至学习中心后，<b>复制地址栏完整链接</b>粘贴到下方即可；或在桌面端使用下方一键书签直接回传。</div></div>' +
      '<div class="bookmarklet-box">' +
      '<div class="bookmarklet-row">' +
      '<a class="bookmarklet-pill" href="' + attr(bookmarklet) + '" onclick="event.preventDefault(); App.copyBookmarklet();" title="拖动此按钮到浏览器书签栏">📌 导入福大座位 Token</a>' +
      '<button class="bookmarklet-copy" type="button" onclick="App.copyBookmarklet()">复制书签代码</button>' +
      '</div>' +
      '<p class="bookmarklet-tip">把绿色按钮<b>拖到浏览器书签栏</b>（手机端可复制代码存为书签）。登录跳转学校学习中心后点一下该书签，即可自动回跳并导入账号。</p>' +
      '</div>' +
      '</div>' +
      '<div class="field"><div class="field-head"><label for="tokenInput">登录跳转链接或 Token</label><button class="field-mini-btn" type="button" onclick="App.pasteToken()">粘贴剪贴板</button></div>' +
      '<textarea id="tokenInput" placeholder="粘贴 https://aiot.fzu.edu.cn/ibs/#/?token=... 或裸 UUID"></textarea></div>' +
      '<div class="field"><label>备注名（可选）</label><input id="tokenRemark" placeholder="留空则自动读取姓名 / 学号" /></div>' +
      '<div class="form-status" id="tokenStatus"></div>' +
      '<button class="btn primary block" type="button" id="btnTokenLogin" onclick="App.addToken()">校验并添加账号</button>' +
      '<p class="form-note">所有预约请求由你的浏览器直连学校接口，Token 仅存在本机 localStorage，不会上传至任何第三方服务器。</p>' +
      '</div>';
    const pwdNotice = state.serverOk === false
      ? '<div class="pwd-static-warn">当前为<b>纯前端直连模式</b>（未检测到本地登录服务），推荐直接使用左侧<b>「官网登录 / Token」</b>。如需在页面内直接输入账密，请在本机国内网络运行 <code>login_server.py</code> 后访问。</div>'
      : (!IS_LOCAL_HOST
        ? '<div class="pwd-static-warn">若本站部署在海外服务器，服务端直连学校换取 Token 可能会超时；如遇超时请直接使用左侧<b>「官网登录 / Token」</b>，由本机浏览器直连学校官网完成登录。</div>'
        : '');
    const pwdForm =
      '<div id="pwdForm" class="' + (mode === 'pwd' ? '' : 'hidden') + '">' +
      pwdNotice +
      '<div class="field"><label>学号 / 工号</label><input id="pwdUser" autocomplete="username" inputmode="numeric" placeholder="例如 2410xxxxxx" /></div>' +
      '<div class="field"><label>统一身份认证密码</label><input id="pwdPass" type="password" autocomplete="current-password" placeholder="不是 WiFi / 超星密码" /></div>' +
      '<div class="field"><label>备注名（可选）</label><input id="pwdRemark" placeholder="例如：账号A" /></div>' +
      '<div class="form-status" id="pwdStatus"></div>' +
      '<button class="btn primary block" type="button" id="btnPwdLogin" onclick="App.loginPassword()">登录并添加账号</button>' +
      '<p class="form-note">密码仅由当前服务实时转发至学校统一身份认证以换取 Token，服务端不存储账号、密码或 Token，所有账号数据仅保存在你的浏览器本地。</p>' +
      '</div>';
    return '<div class="grabber"></div>' +
      '<div class="sheet-head"><div class="sheet-title">账号管理</div>' +
      '<button class="sheet-close" type="button" onclick="App.closeSheet()" aria-label="关闭">×</button></div>' +
      '<div class="sheet-body">' +
      (state.accountMsg ? '<div class="form-status">' + esc(state.accountMsg) + '</div>' : '') +
      serverStatusHtml() +
      '<div class="section-head" style="margin:0 0 8px"><h2 style="font-size:13px">我的账号</h2>' +
      '<button class="link" type="button" onclick="App.verifyActive()">校验当前</button></div>' +
      accountsHtml() +
      '<div class="add-box">' +
      '<h3>添加账号</h3>' +
      '<div class="seg"><button class="' + (mode === 'token' ? 'active' : '') + '" type="button" onclick="App.setAccountMode(\'token\')">官网登录 / Token</button>' +
      '<button class="' + (mode === 'pwd' ? 'active' : '') + '" type="button" onclick="App.setAccountMode(\'pwd\')">本地账密直登</button></div>' +
      tokenForm + pwdForm +
      '</div>' +
      '<div class="account-links">' +
      '<button type="button" onclick="App.exportAccounts()">导出账号 JSON</button>' +
      '<button type="button" onclick="App.importAccounts()">导入 JSON</button>' +
      '<button class="danger" type="button" onclick="App.clearAccounts()">清空全部</button>' +
      '<a href="advanced.html" target="_blank" rel="noopener">高级工具（周计划 / 多账号）</a>' +
      '</div></div>';
  }

  function openAccountSheet(message) {
    state.accountMsg = message || '';
    refreshAccountState();
    showSheet(accountSheetHtml(), 'bottom', 'account');
    checkServer(false);
  }

  function renderAccountSheet() {
    if (state.sheetMode !== 'account') return;
    const sheet = $('#sheet');
    if (!sheet) return;
    const top = sheet.scrollTop;
    sheet.innerHTML = accountSheetHtml();
    sheet.scrollTop = top;
  }

  function updateServerIndicator() {
    const dot = $('#serverDot');
    const text = $('#serverText');
    if (!dot || !text) return;
    const info = serverStatusInfo();
    dot.className = 'server-dot ' + info.cls;
    text.textContent = info.text;
  }

  async function copyBookmarklet() {
    const code = buildBookmarkletCode();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
        toast('已复制书签代码！新建浏览器书签并将网址粘贴为此代码即可', 'success', 3600);
        return;
      }
    } catch (e) { /* fallback below */ }
    window.prompt('复制下方书签代码并保存为浏览器书签网址：', code);
  }

  async function pasteToken() {
    const input = $('#tokenInput');
    if (!input) return;
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const txt = (await navigator.clipboard.readText() || '').trim();
        if (!txt) {
          toast('剪贴板为空', 'error');
          return;
        }
        input.value = txt;
        input.focus();
        const tok = extractToken(txt);
        toast(tok ? '已识别到 Token，点「校验并添加账号」即可' : '已粘贴内容，请确认包含有效 Token', tok ? 'success' : '');
        return;
      }
    } catch (e) { /* ignore */ }
    input.focus();
    toast('浏览器限制读取剪贴板，请在输入框中直接粘贴');
  }

  function setAccountMode(mode) {
    state.accountMode = mode === 'token' ? 'token' : 'pwd';
    renderAccountSheet();
  }

  async function importTokenAccount(raw, remark, options) {
    options = options || {};
    const token = extractToken(raw);
    if (!token) throw new Error('没有识别到有效 token');
    let userName = '', userId = '';
    if (options.verify !== false) {
      const res = await api('/ibs/user/info', {}, token, { timeout: 25000 });
      if (String(res.code) !== '0') throw new Error(res.msg || 'token 校验失败');
      const data = res.data || {};
      const user = data.user || {};
      const attributes = (data.userInfo && data.userInfo.attributes) || {};
      userName = user.userName || attributes.xm || '';
      userId = user.userId || user.campusNumber || data.userInfo && data.userInfo.id || '';
    }
    return upsertAccount({
      token: token,
      name: remark || userName || userId || '未命名',
      userName: userName,
      userId: userId
    });
  }

  async function loginPassword() {
    const user = ($('#pwdUser') && $('#pwdUser').value || '').trim();
    const pass = ($('#pwdPass') && $('#pwdPass').value || '');
    const remark = ($('#pwdRemark') && $('#pwdRemark').value || '').trim();
    const status = $('#pwdStatus');
    const btn = $('#btnPwdLogin');
    if (!user || !pass) {
      if (status) status.textContent = '请填写学号和统一身份认证密码';
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '登录中…'; }
    if (status) status.textContent = '正在连接统一身份认证…';
    try {
      const res = await timeoutFetch((LOCAL_API || '') + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: user, password: pass })
      }, 60000);
      const data = await res.json().catch(function () { return null; });
      if (!data) throw new Error('本地服务返回格式异常');
      if (!data.ok || !data.token) {
        const extra = [data.error, data.hint].filter(Boolean).join('\n');
        throw new Error(extra || '登录失败');
      }
      const info = data.userInfo || {};
      const u = (info.data && info.data.user) || {};
      const attributes = (info.data && info.data.userInfo && info.data.userInfo.attributes) || {};
      upsertAccount({
        token: data.token,
        name: remark || u.userName || attributes.xm || user,
        userName: u.userName || attributes.xm || user,
        userId: u.userId || u.campusNumber || (info.data && info.data.userInfo && info.data.userInfo.id) || user
      });
      closeSheet();
      state.seats = [];
      state.seatKey = '';
      state.selected = null;
      state.myLoadedAt = 0;
      state.homeLoadedAt = 0;
      render();
      if (state.view === 'booking') ensureSeats(true);
      if (state.view === 'my') loadMy(true);
      if (state.view === 'home') loadHome();
      toast('账号已添加', 'success');
    } catch (err) {
      if (status) {
        status.textContent = (err && err.name === 'AbortError')
          ? '登录请求超时，请重试或改用手动 Token'
          : ('登录失败：' + (err.message || '未知错误') + '\n如遇验证码/二次认证，请改用手动 Token。');
      }
      if (btn) { btn.disabled = false; btn.textContent = '登录并添加账号'; }
    }
  }

  async function addToken() {
    const raw = ($('#tokenInput') && $('#tokenInput').value || '').trim();
    const remark = ($('#tokenRemark') && $('#tokenRemark').value || '').trim();
    const status = $('#tokenStatus');
    const btn = $('#btnTokenLogin');
    if (!raw) {
      if (status) status.textContent = '请粘贴 token';
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '校验中…'; }
    if (status) status.textContent = '正在校验 token…';
    try {
      await importTokenAccount(raw, remark, { verify: true });
      closeSheet();
      state.seats = [];
      state.seatKey = '';
      state.selected = null;
      state.myLoadedAt = 0;
      state.homeLoadedAt = 0;
      render();
      if (state.view === 'booking') ensureSeats(true);
      if (state.view === 'my') loadMy(true);
      if (state.view === 'home') loadHome();
      toast('账号已添加', 'success');
    } catch (err) {
      if (status) status.textContent = '添加失败：' + (err.message || '未知错误');
      if (btn) { btn.disabled = false; btn.textContent = '校验并添加账号'; }
    }
  }

  function setActiveAccount(id) {
    setActiveId(id);
    state.seats = [];
    state.seatKey = '';
    state.selected = null;
    state.myLoadedAt = 0;
    state.homeLoadedAt = 0;
    closeSheet();
    render();
    if (state.view === 'booking') ensureSeats(true);
    if (state.view === 'my') loadMy(true);
    toast('已切换到 ' + ((state.account && (state.account.userName || state.account.name)) || '账号'), 'success');
  }

  function deleteAccount(id) {
    const acc = state.accounts.find(function (a) { return a.id === id; });
    confirmModal('删除账号', '确定删除 <b>' + esc((acc && (acc.userName || acc.name)) || '该账号') + '</b> 吗？删除后需要重新添加 token。', '删除', function () {
      removeAccount(id);
      state.seats = [];
      state.seatKey = '';
      state.selected = null;
      state.myLoadedAt = 0;
      state.homeLoadedAt = 0;
      closeSheet();
      setTimeout(function () { openAccountSheet('账号已删除'); }, 280);
    });
  }

  function clearAccounts() {
    confirmModal('清空账号', '确定清空本浏览器保存的全部账号吗？此操作不可撤销。', '清空', function () {
      localStorage.removeItem(LS_ACCOUNTS);
      localStorage.removeItem(LS_ACTIVE);
      refreshAccountState();
      state.seats = [];
      state.seatKey = '';
      state.selected = null;
      state.myLoadedAt = 0;
      state.homeLoadedAt = 0;
      closeSheet();
      setTimeout(function () { openAccountSheet('已清空全部账号'); }, 280);
    });
  }

  async function verifyActive() {
    if (!state.account) { toast('还没有账号'); return; }
    try {
      const res = await api('/ibs/user/info', {}, null, { timeout: 20000 });
      if (String(res.code) !== '0') throw new Error(res.msg || '校验失败');
      const u = (res.data && res.data.user) || {};
      toast('账号有效：' + ((u.userName || state.account.userName) || '') + ' ' + (u.userId || state.account.userId || ''), 'success', 3200);
    } catch (err) {
      toast('校验失败：' + (err.message || '未知错误'), 'error', 3600);
    }
  }

  function exportAccounts() {
    const list = loadAccounts();
    if (!list.length) { toast('没有可导出的账号'); return; }
    const payload = { app: 'fzu-seat-helper', version: 1, exportedAt: new Date().toISOString(), accounts: list };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fzu-seat-accounts.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('已导出（含 token，请妥善保管）', 'success');
  }

  function importAccounts() {
    const input = $('#importFile');
    if (input) input.click();
  }

  async function handleImportFile(event) {
    const file = event.target && event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const incoming = Array.isArray(data) ? data : (data.accounts || []);
      if (!Array.isArray(incoming) || !incoming.length) throw new Error('文件里没有账号');
      let count = 0;
      incoming.forEach(function (raw) {
        if (!raw || !raw.token) return;
        upsertAccount({
          token: String(raw.token),
          name: raw.name || raw.userName || raw.userId || '导入账号',
          userName: raw.userName || '',
          userId: raw.userId || ''
        });
        count += 1;
      });
      if (!count) throw new Error('没有可导入的账号');
      refreshAccountState();
      state.myLoadedAt = 0;
      state.homeLoadedAt = 0;
      closeSheet();
      setTimeout(function () { openAccountSheet('已导入 ' + count + ' 个账号'); }, 260);
      toast('已导入 ' + count + ' 个账号', 'success');
    } catch (err) {
      toast('导入失败：' + (err.message || '文件格式不正确'), 'error', 3600);
    } finally {
      event.target.value = '';
    }
  }

  // ---------------------------------------------------------------- external app

  const App = {
    go: go,
    route: route,
    soon: soon,
    openAccountSheet: openAccountSheet,
    closeSheet: closeSheet,
    setFloor: function (floor) {
      const f = Number(floor) === 4 ? 4 : 5;
      state.floor = f;
      savePrefs({ floor: f });
      state.seats = [];
      state.seatKey = '';
      state.selected = null;
      state.mapView = null;
      state.mapFloor = null;
      render();
    },
    toggleMiniTilt: function () {
      state.miniTilt = !state.miniTilt;
      const stage = $('#miniStage');
      if (stage) stage.classList.toggle('tilted', state.miniTilt);
      const btn = $('#miniTiltBtn');
      if (btn) btn.textContent = state.miniTilt ? '平面视图' : '3D 视角';
    },
    openTimeSheet: openTimeSheet,
    pickDate: pickDate,
    pickSlot: pickSlot,
    removeRange: removeRange,
    clearTimePick: clearTimePick,
    applyDayPreset: applyDayPreset,
    confirmTimePick: confirmTimePick,
    clearSeat: clearSeat,
    openSeatList: openSeatList,
    pickSeatFromList: pickSeatFromList,
    pickSeatFromPool: pickSeatFromPool,
    searchSeat: searchSeat,
    retrySeats: retrySeats,
    mapZoom: function (factor) { zoomAt(factor); },
    mapFit: function () { fitMap(true); },
    toggleMapTilt: function () {
      state.mapTilt = !state.mapTilt;
      const wrap = $('#mapWrap');
      if (wrap) wrap.classList.toggle('tilted', state.mapTilt);
      const btn = $('#btnTilt');
      if (btn) btn.textContent = state.mapTilt ? '平面' : '3D';
    },
    toggleLabels: function () {
      state.showLabels = !state.showLabels;
      updateLabelsClass();
    },
    confirmBooking: confirmBooking,
    doBook: doBook,
    setMyFilter: setMyFilter,
    refreshMy: refreshMy,
    loadMoreMy: loadMoreMy,
    cancelAppointment: cancelAppointment,
    signInAppointment: signInAppointment,
    modalConfirm: function () {
      const fn = state.modalOk;
      state.modalOk = null;
      if (typeof fn === 'function') fn();
    },
    openNotice: openNotice,
    openFire: openFire,
    checkServer: checkServer,
    setAccountMode: setAccountMode,
    copyBookmarklet: copyBookmarklet,
    pasteToken: pasteToken,
    loginPassword: loginPassword,
    addToken: addToken,
    setActiveAccount: setActiveAccount,
    deleteAccount: deleteAccount,
    clearAccounts: clearAccounts,
    verifyActive: verifyActive,
    exportAccounts: exportAccounts,
    importAccounts: importAccounts,
    // 供调试 / 自动化使用
    _state: state,
    _ensureSeats: ensureSeats
  };

  window.App = App;
  window.__SEAT_APP__ = {
    state: state,
    route: route,
    ensureSeats: ensureSeats,
    loginPassword: loginPassword,
    addToken: addToken
  };

  // ---------------------------------------------------------------- boot

  function bindGlobal() {
    const input = $('#importFile');
    if (input) input.addEventListener('change', handleImportFile);
    window.addEventListener('hashchange', route);
  }

  async function importUrlToken() {
    const match = location.href.match(/[?&#]token=([0-9a-fA-F-]{20,})/);
    if (!match) return;
    const token = match[1];
    try {
      // 已经在账号列表里的 token 只切换，不覆盖用户自定义的备注名
      const existing = loadAccounts().find(function (a) { return a.token === token; });
      if (existing) {
        setActiveId(existing.id);
        refreshAccountState();
        toast('已切换到链接中的账号', 'success');
      } else {
        await importTokenAccount(token, '', { verify: true });
        toast('已通过链接导入账号', 'success');
      }
    } catch (err) {
      toast('链接中的 token 无法使用：' + (err.message || '校验失败'), 'error', 3600);
    }
    try {
      let clean = location.href.replace(/([?&#])token=[0-9a-fA-F-]{20,}&?/g, '$1').replace(/[?&#]$/, '');
      clean = clean.replace(/[?&#]token=[0-9a-fA-F-]{20,}/g, '');
      history.replaceState(null, '', clean);
    } catch (e) { /* ignore */ }
  }

  async function boot() {
    refreshAccountState();
    const prefs = loadPrefs();
    state.floor = Number(prefs.floor) === 4 ? 4 : 5;
    const d = defaultSlot();
    state.date = d.date;
    state.ranges = [{ begin: d.begin, end: d.end }];
    state.homeNotice = state.homeNotice || FALLBACK_NOTICE;
    bindGlobal();
    await importUrlToken();
    route();
    checkServer(false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
