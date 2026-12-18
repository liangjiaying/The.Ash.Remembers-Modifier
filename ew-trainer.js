/* ============================================================================
 *  EMBERWAKE — The Ash Remembers · 内置修改器 (In-Game Trainer)
 *  版本 1.2.0
 *
 *  用法：安装后启动游戏，按 F8 或点击屏幕右侧的「🔥 修改器」标签打开面板。
 *  原理：安装脚本在 game.js 的闭包末尾注入桥接对象 window.__EW_TR
 *        （暴露 S 的 getter、save()、dirty、ITEMS/BOOSTS/CRATES 等），
 *        修改器通过桥接直接读写游戏内存中的存档对象 S，并调用游戏自己的
 *        save() 落盘（localStorage + %APPDATA%\EMBERWAKE\emberwake-save.json）。
 *
 *  支持修改：
 *    · 金币        S.gold / S.inventory.coins
 *    · 狩猎点数    S.huntPts
 *    · 余烬印记    S.eventMarks
 *    · 烬灰        S.rebirth.soot
 *    · 灰劫次数    S.rebirth.rebirths
 *    · 等级        S.skills[id].xp（按 xpForLevel(N) 换算，支持全部技能/职业）
 *    · 宝箱数量    S.inventory[宝箱ID]（CRATES + SP_TRUHE_STUFE 全部宝箱）
 *    · 物品数量    S.inventory[*]（可搜索、单项设置、全部批量设置）
 *    · 药瓶生效数量  同时生效上限（原版 TRANK_GRENZE = 3，可调高；并可一键让背包药水全部生效）
 * ========================================================================== */
(function () {
  'use strict';

  if (window.__EW_TRAINER__) return;
  window.__EW_TRAINER__ = true;

  var VERSION = '1.2.0';
  var LS_CAP = 'ew_trainer_potion_cap';
  var DEFAULT_CAP = 3;            // 游戏原版 TRANK_GRENZE
  var MAX_CUR = 999999999999;     // 货币类上限（< 2^53，安全整数）
  var MAX_CNT = 999999999;        // 物品 / 宝箱数量上限
  var MAX_CAP = 99;               // 药瓶同时生效上限的最大值
  var MAX_REBIRTHS = 9999;        // 灰劫次数上限

  /* ------------------------------------------------------------------ 状态 */
  var state = {
    open: false,
    tab: 'res',
    cap: DEFAULT_CAP,
    status: '就绪',
    statusKind: ''
  };
  var undoStack = [];
  state.cap = capGetStored();
  /* 药瓶上限 getter：game.js 安装时已改为读取它（未打补丁时无副作用） */
  window.__ewTrankCap = function () { return state.cap; };

  /* ------------------------------------------------------------------ 小工具 */
  function $(sel, el) { return (el || document).querySelector(sel); }
  function $$(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function sep(n) {
    n = Math.floor(Number(n) || 0);
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function clampInt(v, lo, hi) {
    v = Math.floor(Number(v));
    if (!isFinite(v)) return NaN;
    if (v < lo) v = lo;
    if (v > hi) v = hi;
    return v;
  }
  /* 解析输入：支持 1234567 / 1,000,000 / 100万 / 1.5亿 / 2k / 3m */
  function parseAmount(str) {
    if (str == null) return NaN;
    var s = String(str).trim().replace(/[,，\s_]/g, '').toLowerCase();
    if (!s) return NaN;
    var mult = 1;
    if (/万$/.test(s)) { mult = 1e4; s = s.slice(0, -1); }
    else if (/亿$/.test(s)) { mult = 1e8; s = s.slice(0, -1); }
    else if (/k$/.test(s)) { mult = 1e3; s = s.slice(0, -1); }
    else if (/m$/.test(s)) { mult = 1e6; s = s.slice(0, -1); }
    else if (/b$/.test(s)) { mult = 1e9; s = s.slice(0, -1); }
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    var v = Math.round(parseFloat(s) * mult);
    return isFinite(v) ? v : NaN;
  }
  function clock(ms) {
    var t = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    var p2 = function (x) { return (x < 10 ? '0' : '') + x; };
    return h > 0 ? h + ':' + p2(m) + ':' + p2(s) : p2(m) + ':' + p2(s);
  }
  function nowStr() {
    var d = new Date();
    var p2 = function (x) { return (x < 10 ? '0' : '') + x; };
    return p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
  }

  /* ------------------------------------------------------------------ 游戏桥接 */
  /* 游戏本体是封闭的 IIFE，S / ITEMS / useBoost 等都不是全局变量。
     安装脚本在 game.js 末尾注入 window.__EW_TR 作为唯一访问入口。 */
  var G = null;
  function bridge() {
    if (!G) { try { G = window.__EW_TR || null; } catch (e) { G = null; } }
    return G;
  }
  function getS() {
    var g = bridge();
    if (!g) return null;
    try { return (g.S && typeof g.S === 'object') ? g.S : null; } catch (e) { return null; }
  }
  function locName(name, fallback) {
    var g = bridge();
    try {
      if (g && typeof g.L === 'function') { var r = g.L(name); if (r) return String(r); }
    } catch (e) {}
    return fallback != null ? fallback : String(name == null ? '' : name);
  }
  function itemName(id) {
    var g = bridge();
    try {
      var it = g && g.ITEMS && g.ITEMS[id];
      if (it && it.name) return locName(it.name, id);
    } catch (e) {}
    return id;
  }
  function boostName(id) {
    var g = bridge();
    try {
      var b = g && g.BOOSTS && g.BOOSTS[id];
      if (b && b.name) return locName(b.name, id);
    } catch (e) {}
    return id;
  }

  /* ------------------------------------------------------------------ 技能 / 等级 */
  /* 存档里技能只保存 xp，等级由 levelForXp(xp, skillCap(id)) 换算。
     设为 N 级 = 写入刚好达到 N 级所需的经验值 xpForLevel(N)。 */
  var SKILL_GROUPS = [
    { key: 'gather', label: '采集' },
    { key: 'craft',  label: '制作' },
    { key: 'combat', label: '战斗与其他' }
  ];
  function skillGroupKey(m) {
    if (m && m.kind === 'gather') return 'gather';
    if (m && (m.kind === 'process' || m.kind === 'cremating' || m.kind === 'enchanting')) return 'craft';
    return 'combat';
  }
  function skillMetas() {
    var g = bridge(), s = getS(), out = [], seen = {};
    try {
      if (g && g.SKILLS && g.SKILLS.length) {
        Array.prototype.forEach.call(g.SKILLS, function (sk) {
          if (!sk || !sk.id || seen[sk.id]) return;
          if (s && s.skills && !s.skills[sk.id]) return;   /* 只列存档中真实存在的技能 */
          seen[sk.id] = 1;
          out.push(sk);
        });
      }
    } catch (e) {}
    if (s && s.skills) {
      Object.keys(s.skills).forEach(function (id) {
        if (!seen[id]) { seen[id] = 1; out.push({ id: id, name: id, kind: '' }); }
      });
    }
    return out;
  }
  function skillLabel(id) {
    var metas = skillMetas();
    for (var i = 0; i < metas.length; i++) if (metas[i].id === id) return locName(metas[i].name, id);
    return id;
  }
  function skillApiReady() {
    var g = bridge();
    return !!(g && typeof g.xpForLevel === 'function' && typeof g.skillLevel === 'function' && typeof g.skillCap === 'function');
  }
  function skillCapOf(id) {
    var g = bridge();
    try {
      if (g && typeof g.skillCap === 'function') { var c = Number(g.skillCap(id)); if (c > 0) return c; }
    } catch (e) {}
    try { if (g && g.CFG && g.CFG.maxLevel) return Number(g.CFG.maxLevel); } catch (e) {}
    return 100;
  }
  function skillLvOf(id) {
    var g = bridge();
    try { if (g && typeof g.skillLevel === 'function') return Number(g.skillLevel(id)) || 1; } catch (e) {}
    return 1;
  }
  function xpForLv(n) {
    var g = bridge();
    try { if (g && typeof g.xpForLevel === 'function') { var v = Number(g.xpForLevel(n)); if (isFinite(v) && v >= 0) return v; } } catch (e) {}
    return NaN;
  }

  /* ------------------------------------------------------------------ 数值字段 */
  var FIELDS = [
    { id: 'gold',       name: '金币',     sub: 'Gold',        quick: [['+1万', 10000], ['+100万', 1000000], ['+10亿', 1000000000]], max: true },
    { id: 'huntPts',    name: '狩猎点数', sub: 'Hunt Points', quick: [['+1万', 10000], ['+100万', 1000000], ['+10亿', 1000000000]], max: true },
    { id: 'eventMarks', name: '余烬印记', sub: 'Ember Marks', quick: [['+1万', 10000], ['+100万', 1000000], ['+10亿', 1000000000]], max: true },
    { id: 'soot',       name: '烬灰',     sub: 'Ember Ash',   quick: [['+1万', 10000], ['+100万', 1000000], ['+10亿', 1000000000]], max: true },
    { id: 'rebirths',   name: '灰劫次数', sub: 'Ashfalls',    quick: [['-1', -1], ['+1', 1], ['+5', 5]], max: false,
      note: '灰劫次数会参与敌人强度与部分解锁条件的计算，请谨慎修改。' }
  ];
  var FIELD_BY_ID = {};
  FIELDS.forEach(function (f) { FIELD_BY_ID[f.id] = f; });

  function readField(s, id) {
    if (!s) return 0;
    switch (id) {
      case 'gold': return Number(s.gold) || 0;
      case 'huntPts': return Number(s.huntPts) || 0;
      case 'eventMarks': return Number(s.eventMarks) || 0;
      case 'soot': return Number(s.rebirth && s.rebirth.soot) || 0;
      case 'rebirths': return Number(s.rebirth && s.rebirth.rebirths) || 0;
    }
    return 0;
  }
  function writeField(s, id, v) {
    switch (id) {
      case 'gold':
        s.gold = v;
        if (!s.inventory || typeof s.inventory !== 'object') s.inventory = {};
        s.inventory.coins = v;
        break;
      case 'huntPts': s.huntPts = v; break;
      case 'eventMarks': s.eventMarks = v; break;
      case 'soot':
        if (!s.rebirth || typeof s.rebirth !== 'object') s.rebirth = {};
        s.rebirth.soot = v;
        break;
      case 'rebirths':
        if (!s.rebirth || typeof s.rebirth !== 'object') s.rebirth = {};
        s.rebirth.rebirths = v;
        break;
    }
  }

  /* ------------------------------------------------------------------ 物品 / 宝箱 */
  function crateIds() {
    var g = bridge();
    if (!g) return [];
    var ids = [], seen = {};
    function add(id) { if (id && !seen[id]) { seen[id] = 1; ids.push(id); } }
    /* 先按商店/稀有度顺序列出常见宝箱 */
    try {
      ['wooden_crate', 'iron_cache', 'veteran_chest', 'tyrant_hoard', 'astral_chest', 'pandemonium_hoard',
       'event_crate', 'night_crate', 'schatztruhe', 'schatztruhe_klein', 'hort_chest', 'hort_hoard'
      ].forEach(function (id) { if (g.CRATES && g.CRATES[id]) add(id); });
    } catch (e) {}
    try { Object.keys(g.CRATES || {}).forEach(add); } catch (e) {}
    try { Object.keys(g.SP_TRUHE_STUFE || {}).forEach(add); } catch (e) {}
    return ids;
  }
  function invIdsSorted(s) {
    var ids = [];
    if (s && s.inventory) {
      Object.keys(s.inventory).forEach(function (id) { if (id !== 'coins') ids.push(id); });
    }
    ids.sort(function (a, b) {
      var na = itemName(a), nb = itemName(b);
      var c = 0;
      try { c = na.localeCompare(nb, 'zh-Hans-CN'); } catch (e) { c = na < nb ? -1 : (na > nb ? 1 : 0); }
      return c || (a < b ? -1 : (a > b ? 1 : 0));
    });
    return ids;
  }
  function invOld(s, id) {
    return (s.inventory && Object.prototype.hasOwnProperty.call(s.inventory, id)) ? s.inventory[id] : undefined;
  }
  function invSet(s, id, v) {
    if (!s.inventory || typeof s.inventory !== 'object') s.inventory = {};
    if (v > 0) s.inventory[id] = v;
    else delete s.inventory[id];
  }
  function restoreInvEntries(s, entries) {
    entries.forEach(function (e) {
      if (e.old === undefined) { if (s.inventory) delete s.inventory[e.id]; }
      else invSet(s, e.id, e.old);
    });
  }

  /* ------------------------------------------------------------------ 药瓶 */
  function capGetStored() {
    try {
      var v = parseInt(localStorage.getItem(LS_CAP), 10);
      return (v >= 1 && v <= MAX_CAP) ? v : DEFAULT_CAP;
    } catch (e) { return DEFAULT_CAP; }
  }
  function capStore(v) { try { localStorage.setItem(LS_CAP, String(v)); } catch (e) {} }

  /* 同步药瓶上限：暴露 window.__ewTrankCap（game.js 的上限判定已改为读取它）。
     返回 true 表示游戏端补丁在位。 */
  function syncCap() {
    window.__ewTrankCap = function () { return state.cap; };
    var g = bridge();
    var ok = !!(g && g.capPatched);
    if (ok) { try { if (typeof g.updateBoostBar === 'function') g.updateBoostBar(); } catch (e) {} }
    return ok;
  }
  /* 所有“药水类”增益（glyph === 'potion' 且非诅咒） */
  function potionBoostIds() {
    var g = bridge(), out = [];
    if (!g || !g.BOOSTS) return out;
    try {
      Object.keys(g.BOOSTS).forEach(function (id) {
        var b = g.BOOSTS[id];
        if (!b || !b.dur) return;
        if (b.glyph !== 'potion') return;
        if ((b.amt || 0) < 0) return;
        out.push(id);
      });
    } catch (e) {}
    return out;
  }
  function activeBoostList(s) {
    var now = Date.now(), out = [];
    if (s && s.boosts) {
      Object.keys(s.boosts).forEach(function (id) {
        var end = Number(s.boosts[id]) || 0;
        if (end > now) out.push({ id: id, end: end });
      });
    }
    out.sort(function (a, b) { return b.end - a.end; });
    return out;
  }
  function activePotionCount(s) {
    var g = bridge();
    try { if (g && typeof g.traenkeAktiv === 'function') return g.traenkeAktiv().length; } catch (e) {}
    var now = Date.now(), n = 0;
    if (s && s.boosts) {
      Object.keys(s.boosts).forEach(function (id) {
        if (s.boosts[id] > now) { try { if (g && g.BOOSTS && g.BOOSTS[id]) n++; } catch (e) {} }
      });
    }
    return n;
  }
  function stockOf(s, id) {
    var g = bridge();
    try { if (g && typeof g.bestandGesamt === 'function') return g.bestandGesamt(id) || 0; } catch (e) {}
    return (s && s.inventory && s.inventory[id]) || 0;
  }
  function potionDuration(id) {
    var g = bridge(), d = 0;
    try { if (g && typeof g.trankDauerMs === 'function') d = g.trankDauerMs(id) || 0; } catch (e) {}
    if (!(d > 0)) { try { d = (g && g.BOOSTS && g.BOOSTS[id] && g.BOOSTS[id].dur) || 0; } catch (e) {} }
    return d;
  }
  function cloneBoosts(s) {
    try { return JSON.parse(JSON.stringify(s.boosts || {})); } catch (e) { return {}; }
  }

  /* ------------------------------------------------------------------ 撤销 / 保存 / 状态 */
  function pushUndo(rec) {
    undoStack.push(rec);
    if (undoStack.length > 40) undoStack.shift();
    updateUndoBtn();
  }
  function updateUndoBtn() {
    var b = $('#ew-tr-foot [data-act="undo"]');
    if (b) { b.disabled = undoStack.length === 0; b.textContent = undoStack.length ? ('撤销 (' + undoStack.length + ')') : '撤销'; }
  }
  function setStatus(msg, kind) {
    state.status = msg;
    state.statusKind = kind || '';
    var el = $('#ew-tr-status');
    if (el) {
      el.textContent = nowStr() + ' · ' + msg;
      el.className = state.statusKind;
      el.title = el.textContent;
    }
  }
  function persist(msg) {
    var g = bridge(), ok = true;
    try { if (g && typeof g.save === 'function') g.save(); else ok = false; } catch (e) { ok = false; }
    try {
      if (g && g.dirty) {
        g.dirty.topbar = true; g.dirty.inv = true; g.dirty.content = true; g.dirty.sidebar = true; g.dirty.hud = true;
      }
    } catch (e) {}
    try { if (g && typeof g.updateBoostBar === 'function') g.updateBoostBar(); } catch (e) {}
    setStatus(msg + (ok ? '（已保存）' : '（已修改，保存调用失败）'), ok ? 'ok' : 'warn');
    refreshLive(true);
  }

  /* ------------------------------------------------------------------ 修改操作 */
  function applyField(id, value) {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    var f = FIELD_BY_ID[id];
    if (!f) return;
    if (!isFinite(value)) { setStatus('请输入有效数字（支持 100万 / 1.5亿 写法）', 'warn'); return; }
    var hi = (id === 'rebirths') ? MAX_REBIRTHS : MAX_CUR;
    value = clampInt(value, 0, hi);
    var old = readField(s, id);
    if (old === value) { setStatus(f.name + ' 未变化：' + sep(value)); return; }
    pushUndo({ k: 'field', id: id, old: old });
    writeField(s, id, value);
    persist(f.name + ' 已设为 ' + sep(value));
  }

  function applyInv(id, value) {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    if (!id) return;
    if (!isFinite(value)) { setStatus('请输入有效数字', 'warn'); return; }
    value = clampInt(value, 0, MAX_CNT);
    var old = invOld(s, id);
    if ((old || 0) === value) { setStatus(itemName(id) + ' 未变化：' + sep(value)); return; }
    pushUndo({ k: 'inv', entries: [{ id: id, old: old }] });
    invSet(s, id, value);
    persist(itemName(id) + ' 数量已设为 ' + sep(value));
  }

  function applyInvBulk(ids, value, label) {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    if (!isFinite(value)) { setStatus('请输入有效数字', 'warn'); return; }
    value = clampInt(value, 0, MAX_CNT);
    var entries = [];
    ids.forEach(function (id) {
      var old = invOld(s, id);
      if ((old || 0) !== value) entries.push({ id: id, old: old });
    });
    if (!entries.length) { setStatus(label + ' 未变化'); return; }
    pushUndo({ k: 'inv', entries: entries });
    entries.forEach(function (e) { invSet(s, e.id, value); });
    persist(label + '：' + entries.length + ' 项已设为 ' + sep(value));
  }

  function addInvBulk(ids, add, label) {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    var entries = [];
    ids.forEach(function (id) {
      var old = invOld(s, id);
      var nv = clampInt((old || 0) + add, 0, MAX_CNT);
      if ((old || 0) !== nv) entries.push({ id: id, old: old, nv: nv });
    });
    if (!entries.length) { setStatus(label + ' 未变化'); return; }
    pushUndo({ k: 'inv', entries: entries.map(function (e) { return { id: e.id, old: e.old }; }) });
    entries.forEach(function (e) { invSet(s, e.id, e.nv); });
    persist(label + '：' + entries.length + ' 项各 ' + (add >= 0 ? '+' : '') + sep(add));
  }

  function applyCap(n) {
    if (!isFinite(n)) { setStatus('请输入 1 ~ ' + MAX_CAP + ' 之间的整数', 'warn'); return; }
    n = clampInt(n, 1, MAX_CAP);
    if (n === state.cap) { setStatus('药瓶同时生效上限已经是 ' + n); return; }
    pushUndo({ k: 'cap', old: state.cap });
    state.cap = n;
    capStore(n);
    var ok = syncCap();
    persist('药瓶同时生效上限已设为 ' + n + (ok ? '' : '（游戏未打上限补丁，请重新运行安装脚本）'));
    if (state.tab === 'potions') renderTab();
  }

  function potionActivateAll() {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    var ids = potionBoostIds(), now = Date.now(), n = 0;
    var old = cloneBoosts(s);
    if (!s.boosts || typeof s.boosts !== 'object') s.boosts = {};
    ids.forEach(function (id) {
      if (!(stockOf(s, id) > 0)) return;
      var dur = potionDuration(id);
      if (!(dur > 0)) return;
      s.boosts[id] = now + dur;
      n++;
    });
    if (!n) { setStatus('背包 / 银行里没有可生效的药水', 'warn'); return; }
    pushUndo({ k: 'boosts', old: old });
    persist(n + ' 种药水已全部生效');
  }

  function potionClear() {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    var old = cloneBoosts(s), n = 0;
    if (s.boosts && typeof s.boosts === 'object') {
      potionBoostIds().forEach(function (id) {
        if (Object.prototype.hasOwnProperty.call(s.boosts, id)) { delete s.boosts[id]; n++; }
      });
    }
    if (!n) { setStatus('当前没有生效中的药水'); return; }
    pushUndo({ k: 'boosts', old: old });
    persist('已清除 ' + n + ' 种药水效果');
  }

  function applySkillLevel(id, value) {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    if (!id) return;
    if (!skillApiReady()) { setStatus('游戏桥接版本过旧，缺少等级接口，请重新运行「安装修改器.bat」', 'warn'); return; }
    if (!s.skills || !s.skills[id]) { setStatus('存档中没有该技能：' + id, 'warn'); return; }
    if (!isFinite(value)) { setStatus('请输入有效等级（1 ~ 上限）', 'warn'); return; }
    var cap = skillCapOf(id);
    var n = Math.floor(value);
    if (n < 1) n = 1;
    if (n > cap) n = cap;
    var cur = skillLvOf(id);
    if (cur === n) { setStatus(skillLabel(id) + ' 已经是 ' + n + ' 级'); return; }
    var targetXp = xpForLv(n);
    if (!isFinite(targetXp)) { setStatus('无法换算等级经验，请重新运行「安装修改器.bat」', 'warn'); return; }
    var oldXp = Number(s.skills[id].xp) || 0;
    pushUndo({ k: 'skill', entries: [{ id: id, old: oldXp }] });
    s.skills[id].xp = targetXp;
    persist(skillLabel(id) + ' 等级已设为 ' + n + ' / ' + cap);
  }

  /* value 为 null 时表示全部升到各自上限（满级） */
  function applySkillBulk(ids, value) {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    if (!skillApiReady()) { setStatus('游戏桥接版本过旧，缺少等级接口，请重新运行「安装修改器.bat」', 'warn'); return; }
    if (value !== null && !isFinite(value)) { setStatus('请输入有效等级（1 ~ 上限）', 'warn'); return; }
    var entries = [], skipped = 0;
    ids.forEach(function (id) {
      if (!s.skills || !s.skills[id]) return;
      var cap = skillCapOf(id);
      var n = (value === null) ? cap : Math.max(1, Math.min(cap, Math.floor(value)));
      if (skillLvOf(id) === n) { skipped++; return; }
      var tx = xpForLv(n);
      if (!isFinite(tx)) { skipped++; return; }
      entries.push({ id: id, old: Number(s.skills[id].xp) || 0, xp: tx, n: n });
    });
    if (!entries.length) { setStatus('全部技能等级未变化'); return; }
    pushUndo({ k: 'skill', entries: entries.map(function (e) { return { id: e.id, old: e.old }; }) });
    entries.forEach(function (e) { s.skills[e.id].xp = e.xp; });
    persist((value === null ? '全部技能已满级' : '全部技能等级已设为 ' + Math.floor(value)) + '（' + entries.length + ' 项）');
  }

  function undo() {
    var s = getS();
    if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
    var rec = undoStack.pop();
    updateUndoBtn();
    if (!rec) { setStatus('没有可撤销的操作'); return; }
    if (rec.k === 'field') {
      writeField(s, rec.id, rec.old);
      persist('已撤销：' + FIELD_BY_ID[rec.id].name + ' 恢复为 ' + sep(rec.old));
    } else if (rec.k === 'inv') {
      restoreInvEntries(s, rec.entries);
      persist('已撤销物品数量修改（' + rec.entries.length + ' 项）');
    } else if (rec.k === 'skill') {
      rec.entries.forEach(function (e) {
        if (s.skills && s.skills[e.id]) s.skills[e.id].xp = e.old;
      });
      persist('已撤销等级修改（' + rec.entries.length + ' 项）');
    } else if (rec.k === 'boosts') {
      s.boosts = rec.old;
      persist('已撤销药水效果修改');
    } else if (rec.k === 'cap') {
      state.cap = rec.old;
      capStore(rec.old);
      syncCap();
      persist('药瓶同时生效上限已恢复为 ' + rec.old);
      if (state.tab === 'potions') renderTab();
    }
  }

  /* ------------------------------------------------------------------ 面板渲染 */
  function invRowHtml(s, id) {
    var cur = (s && s.inventory && s.inventory[id]) || 0;
    var nm = itemName(id);
    return '<div class="ew-tr-item" data-inv-row="' + esc(id) + '" data-search="' + esc((nm + ' ' + id).toLowerCase()) + '">' +
      '<div class="ew-tr-iname"><span class="ew-tr-ititle">' + esc(nm) + '</span><span class="ew-tr-iid">' + esc(id) + '</span></div>' +
      '<span class="ew-tr-icur" data-live-inv="' + esc(id) + '">' + sep(cur) + '</span>' +
      '<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-input="inv" data-id="' + esc(id) + '" placeholder="数量">' +
      '<button type="button" class="ew-tr-btn primary" data-act="set-inv" data-id="' + esc(id) + '">设为</button>' +
      '</div>';
  }

  function htmlRes() {
    var h = '<div class="ew-tr-tip">修改立即写入当前存档（内存 + 浏览器存档 + 本地镜像文件）。输入框支持 <b style="white-space:nowrap">100万</b>、<b style="white-space:nowrap">1.5亿</b> 这类写法。</div>';
    FIELDS.forEach(function (f) {
      h += '<div class="ew-tr-card" data-field-card="' + f.id + '">';
      h += '<div class="ew-tr-cardhead"><div class="ew-tr-fname">' + esc(f.name) + '<small>' + esc(f.sub) + '</small></div>' +
           '<div class="ew-tr-cur">当前 <b data-live="' + f.id + '">—</b></div></div>';
      h += '<div class="ew-tr-ctl">';
      h += '<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-input="field" data-field="' + f.id + '" placeholder="目标值">';
      h += '<button type="button" class="ew-tr-btn primary" data-act="set-field" data-field="' + f.id + '">设为</button>';
      f.quick.forEach(function (q) {
        h += '<button type="button" class="ew-tr-btn" data-act="add-field" data-field="' + f.id + '" data-add="' + q[1] + '">' + esc(q[0]) + '</button>';
      });
      if (f.max) h += '<button type="button" class="ew-tr-btn" data-act="max-field" data-field="' + f.id + '">最大</button>';
      h += '</div>';
      if (f.note) h += '<div class="ew-tr-note">' + esc(f.note) + '</div>';
      h += '</div>';
    });
    return h;
  }

  function htmlCrates(s) {
    var ids = crateIds();
    var h = '<div class="ew-tr-tip">直接设置各类宝箱的数量；尚未拥有的宝箱也可以直接发放。共 <b>' + ids.length + '</b> 种。</div>';
    h += '<div class="ew-tr-bulk"><span>全部宝箱设为</span>' +
         '<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-input="bulk-crates" placeholder="如 999">' +
         '<button type="button" class="ew-tr-btn primary" data-act="set-all-crates">应用</button>' +
         '<button type="button" class="ew-tr-btn" data-act="add-all-crates" data-add="100">全部+100</button>' +
         '<button type="button" class="ew-tr-btn" data-act="add-all-crates" data-add="1000">全部+1000</button></div>';
    h += '<div class="ew-tr-list">';
    ids.forEach(function (id) { h += invRowHtml(s, id); });
    h += '</div>';
    return h;
  }

  function htmlItems(s) {
    var ids = invIdsSorted(s);
    var h = '<div class="ew-tr-tip">编辑背包中每种物品的数量（设为 0 即移除）。当前共 <b>' + ids.length + '</b> 种物品。</div>';
    h += '<div class="ew-tr-bulk"><input type="text" autocomplete="off" spellcheck="false" data-input="item-search" placeholder="🔍 搜索物品名称或 ID…"></div>';
    h += '<div class="ew-tr-bulk"><span>全部物品设为</span>' +
         '<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-input="bulk-items" placeholder="如 9999">' +
         '<button type="button" class="ew-tr-btn primary" data-act="set-all-items">应用</button>' +
         '<button type="button" class="ew-tr-btn" data-act="add-all-items" data-add="1000">全部+1000</button>' +
         '<button type="button" class="ew-tr-btn" data-act="add-all-items" data-add="10000">全部+1万</button></div>';
    h += '<div class="ew-tr-list ew-tr-items">';
    ids.forEach(function (id) { h += invRowHtml(s, id); });
    h += '</div>';
    return h;
  }

  function htmlPotions() {
    var h = '';
    h += '<div class="ew-tr-potion-head"><span>当前生效 <b id="ew-tr-potion-count">0</b> 瓶</span>' +
         '<span class="ew-tr-dim">同时生效上限 <b>' + state.cap + '</b>（原版 ' + DEFAULT_CAP + '）</span></div>';
    h += '<div class="ew-tr-chips" id="ew-tr-potion-list"></div>';
    h += '<div class="ew-tr-sec">同时生效上限（药瓶生效数量）</div>';
    h += '<div class="ew-tr-ctl"><input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-input="potion-cap" placeholder="1 ~ ' + MAX_CAP + '，默认 ' + DEFAULT_CAP + '" value="' + state.cap + '">' +
         '<button type="button" class="ew-tr-btn primary" data-act="cap-apply">应用上限</button>' +
         '<button type="button" class="ew-tr-btn" data-act="cap-reset">恢复默认 ' + DEFAULT_CAP + '</button></div>';
    h += '<div class="ew-tr-tip">原版最多同时生效 ' + DEFAULT_CAP + ' 瓶药水；调高上限后，在游戏里继续饮用药水即可突破限制，所有药水会同时生效（已生效的药水不受影响）。上限设置会跨重启保留。</div>';
    h += '<div class="ew-tr-sec">快捷操作</div>';
    h += '<div class="ew-tr-ctl"><button type="button" class="ew-tr-btn primary" data-act="potion-activate-all">背包药水全部生效</button>' +
         '<button type="button" class="ew-tr-btn" data-act="potion-clear">清除药水效果</button></div>';
    h += '<div class="ew-tr-tip">“背包药水全部生效”会让背包 / 银行里所有药水各获得一次完整时长，不消耗药水数量。</div>';
    return h;
  }

  function skillRowHtml(m) {
    var id = m.id;
    return '<div class="ew-tr-item ew-tr-skill" data-skill-row="' + esc(id) + '">' +
      '<div class="ew-tr-iname"><span class="ew-tr-ititle">' + esc(locName(m.name, id)) + '</span><span class="ew-tr-iid">' + esc(id) + '</span></div>' +
      '<span class="ew-tr-icur ew-tr-lvcur" data-live-lv="' + esc(id) + '">—</span>' +
      '<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-input="skill" data-id="' + esc(id) + '" placeholder="等级">' +
      '<button type="button" class="ew-tr-btn primary" data-act="set-skill" data-id="' + esc(id) + '">设为</button>' +
      '<button type="button" class="ew-tr-btn" data-act="max-skill" data-id="' + esc(id) + '">满级</button>' +
      '</div>';
  }

  function htmlLevels(s) {
    var g = bridge();
    var h = '<div class="ew-tr-tip">直接设置各技能 / 职业的等级（原版上限通常为 <b>100</b>，灰烬轮回加成时更高）。设为 N 级会写入刚好达到 N 级所需的经验值。</div>';
    if (!skillApiReady() || !g || !g.SKILLS) {
      h += '<div class="ew-tr-note">当前游戏桥接版本过旧，缺少等级接口，请重新运行「安装修改器.bat」后再试。</div>';
      return h;
    }
    h += '<div class="ew-tr-bulk"><span>全部等级设为</span>' +
         '<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-input="bulk-levels" placeholder="1 ~ 100">' +
         '<button type="button" class="ew-tr-btn primary" data-act="set-all-levels">应用</button>' +
         '<button type="button" class="ew-tr-btn" data-act="max-all-levels">全部满级</button></div>';
    var metas = skillMetas();
    SKILL_GROUPS.forEach(function (grp) {
      var list = metas.filter(function (m) { return skillGroupKey(m) === grp.key; });
      if (!list.length) return;
      h += '<div class="ew-tr-sec">' + esc(grp.label) + '<span class="ew-tr-dim" data-live-gsum="' + grp.key + '">总计 —</span></div>';
      h += '<div class="ew-tr-list ew-tr-skills">';
      list.forEach(function (m) { h += skillRowHtml(m); });
      h += '</div>';
    });
    return h;
  }

  function renderTab() {
    var body = $('#ew-tr-body');
    if (!body) return;
    var s = getS();
    if (state.tab === 'res') body.innerHTML = htmlRes();
    else if (state.tab === 'levels') body.innerHTML = htmlLevels(s);
    else if (state.tab === 'crates') body.innerHTML = htmlCrates(s);
    else if (state.tab === 'items') body.innerHTML = htmlItems(s);
    else if (state.tab === 'potions') body.innerHTML = htmlPotions();
    $$('#ew-tr-tabs [data-act="tab"]').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === state.tab); });
    body.scrollTop = 0;
    refreshLive(true);
  }

  /* 实时刷新当前数值（每 0.5 秒，面板打开时） */
  function refreshLive() {
    var s = getS();
    if (!s) return;
    $$('#ew-tr-body [data-live]').forEach(function (el) {
      var txt = sep(readField(s, el.dataset.live));
      if (el.textContent !== txt) el.textContent = txt;
    });
    $$('#ew-tr-body [data-live-inv]').forEach(function (el) {
      var id = el.dataset.liveInv;
      var txt = sep((s.inventory && s.inventory[id]) || 0);
      if (el.textContent !== txt) el.textContent = txt;
    });
    var lvEls = $$('#ew-tr-body [data-live-lv]');
    if (lvEls.length) {
      lvEls.forEach(function (el) {
        var id = el.dataset.liveLv;
        var txt = skillLvOf(id) + '/' + skillCapOf(id);
        if (el.textContent !== txt) el.textContent = txt;
      });
      var sums = {};
      skillMetas().forEach(function (m) {
        var k = skillGroupKey(m);
        sums[k] = (sums[k] || 0) + skillLvOf(m.id);
      });
      $$('#ew-tr-body [data-live-gsum]').forEach(function (el) {
        var txt = '总计 ' + (sums[el.dataset.liveGsum] || 0);
        if (el.textContent !== txt) el.textContent = txt;
      });
    }
    var listEl = $('#ew-tr-potion-list'), cntEl = $('#ew-tr-potion-count');
    if (listEl || cntEl) {
      if (cntEl) { var c = String(activePotionCount(s)); if (cntEl.textContent !== c) cntEl.textContent = c; }
      if (listEl) {
        var now = Date.now(), chips = '';
        activeBoostList(s).forEach(function (it) {
          chips += '<span class="ew-tr-chip"><b>' + esc(boostName(it.id)) + '</b><i>' + clock(it.end - now) + '</i></span>';
        });
        if (!chips) chips = '<span class="ew-tr-dim">暂无生效中的药水</span>';
        if (listEl.__html !== chips) { listEl.innerHTML = chips; listEl.__html = chips; }
      }
    }
  }

  /* ------------------------------------------------------------------ 交互 */
  function inputVal(sel) {
    var el = $('#ew-tr-body ' + sel);
    return el ? el.value : '';
  }

  function handleAct(act, btn) {
    var s = getS();
    var v;
    switch (act) {
      case 'tab':
        state.tab = btn.dataset.tab;
        renderTab();
        break;

      case 'set-field': {
        var fid = btn.dataset.field;
        var inp = $('#ew-tr-body [data-input="field"][data-field="' + fid + '"]');
        v = parseAmount(inp && inp.value);
        if (!isFinite(v)) { setStatus('请输入有效数字（支持 100万 / 1.5亿 写法）', 'warn'); if (inp) inp.focus(); return; }
        applyField(fid, v);
        break;
      }
      case 'add-field': {
        if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
        applyField(btn.dataset.field, readField(s, btn.dataset.field) + Number(btn.dataset.add));
        break;
      }
      case 'max-field': {
        var f = FIELD_BY_ID[btn.dataset.field];
        applyField(btn.dataset.field, f ? (f.id === 'rebirths' ? MAX_REBIRTHS : MAX_CUR) : 0);
        break;
      }

      case 'set-skill': {
        var sid = btn.dataset.id;
        var srow = btn.closest('[data-skill-row]');
        var sinp = srow && srow.querySelector('input[data-input="skill"]');
        v = parseAmount(sinp && sinp.value);
        if (!isFinite(v)) { setStatus('请输入有效等级（1 ~ 上限）', 'warn'); if (sinp) sinp.focus(); return; }
        applySkillLevel(sid, v);
        break;
      }
      case 'max-skill': applySkillLevel(btn.dataset.id, skillCapOf(btn.dataset.id)); break;
      case 'set-all-levels': {
        v = parseAmount(inputVal('[data-input="bulk-levels"]'));
        if (!isFinite(v)) { setStatus('请输入有效等级（1 ~ 上限）', 'warn'); return; }
        applySkillBulk(skillMetas().map(function (m) { return m.id; }), v);
        break;
      }
      case 'max-all-levels': applySkillBulk(skillMetas().map(function (m) { return m.id; }), null); break;

      case 'set-inv': {
        var id = btn.dataset.id;
        var row = btn.closest('[data-inv-row]');
        var inp2 = row && row.querySelector('input[data-input="inv"]');
        v = parseAmount(inp2 && inp2.value);
        if (!isFinite(v)) { setStatus('请输入有效数字', 'warn'); if (inp2) inp2.focus(); return; }
        applyInv(id, v);
        break;
      }
      case 'set-all-crates': {
        v = parseAmount(inputVal('[data-input="bulk-crates"]'));
        if (!isFinite(v)) { setStatus('请输入有效数字', 'warn'); return; }
        applyInvBulk(crateIds(), v, '全部宝箱');
        break;
      }
      case 'add-all-crates': {
        addInvBulk(crateIds(), Number(btn.dataset.add) || 0, '全部宝箱');
        break;
      }
      case 'set-all-items': {
        if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
        v = parseAmount(inputVal('[data-input="bulk-items"]'));
        if (!isFinite(v)) { setStatus('请输入有效数字', 'warn'); return; }
        applyInvBulk(invIdsSorted(s), v, '全部物品');
        break;
      }
      case 'add-all-items': {
        if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
        addInvBulk(invIdsSorted(s), Number(btn.dataset.add) || 0, '全部物品');
        break;
      }

      case 'cap-apply': {
        v = parseAmount(inputVal('[data-input="potion-cap"]'));
        if (!isFinite(v) || v < 1) { setStatus('请输入 1 ~ ' + MAX_CAP + ' 之间的整数', 'warn'); return; }
        applyCap(v);
        break;
      }
      case 'cap-reset': applyCap(DEFAULT_CAP); break;
      case 'potion-activate-all': potionActivateAll(); break;
      case 'potion-clear': potionClear(); break;

      case 'undo': undo(); break;
      case 'save':
        if (!s) { setStatus('游戏存档尚未载入，请先进入游戏', 'warn'); return; }
        persist('已手动保存当前存档');
        break;
      case 'close': toggle(false); break;
    }
  }

  function toggle(force) {
    state.open = (force === undefined) ? !state.open : !!force;
    var p = $('#ew-tr-panel'), fab = $('#ew-tr-fab');
    if (p) p.hidden = !state.open;
    if (fab) fab.style.display = state.open ? 'none' : '';
    if (state.open) {
      renderTab();
      setStatus('修改器已打开 · 修改立即生效并自动保存');
    }
  }

  function onKeydown(ev) {
    /* 面板内的按键不要传给游戏（避免触发游戏快捷键） */
    ev.stopPropagation();
    if (ev.key !== 'Enter') return;
    var t = ev.target;
    if (!t || t.tagName !== 'INPUT') return;
    var kind = t.dataset.input;
    if (!kind) return;
    ev.preventDefault();
    var b;
    if (kind === 'field') {
      b = $('#ew-tr-body [data-act="set-field"][data-field="' + t.dataset.field + '"]');
      if (b) handleAct('set-field', b);
    } else if (kind === 'inv') {
      var row = t.closest('[data-inv-row]');
      b = row && row.querySelector('[data-act="set-inv"]');
      if (b) handleAct('set-inv', b);
    } else if (kind === 'skill') {
      var srow = t.closest('[data-skill-row]');
      b = srow && srow.querySelector('[data-act="set-skill"]');
      if (b) handleAct('set-skill', b);
    } else if (kind === 'bulk-levels') {
      b = $('#ew-tr-body [data-act="set-all-levels"]'); if (b) handleAct('set-all-levels', b);
    } else if (kind === 'bulk-crates') {
      b = $('#ew-tr-body [data-act="set-all-crates"]'); if (b) handleAct('set-all-crates', b);
    } else if (kind === 'bulk-items') {
      b = $('#ew-tr-body [data-act="set-all-items"]'); if (b) handleAct('set-all-items', b);
    } else if (kind === 'potion-cap') {
      b = $('#ew-tr-body [data-act="cap-apply"]'); if (b) handleAct('cap-apply', b);
    }
  }

  function onInput(ev) {
    var t = ev.target;
    if (!t || !t.dataset || t.dataset.input !== 'item-search') return;
    var q = String(t.value || '').trim().toLowerCase();
    $$('#ew-tr-body .ew-tr-item').forEach(function (row) {
      var hay = row.dataset.search || '';
      row.hidden = !!q && hay.indexOf(q) < 0;
    });
  }

  function bindDrag(panel, head) {
    var drag = null;
    head.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      if (ev.target.closest && ev.target.closest('button')) return;
      var r = panel.getBoundingClientRect();
      drag = { dx: ev.clientX - r.left, dy: ev.clientY - r.top };
      panel.style.right = 'auto';
      panel.style.left = r.left + 'px';
      panel.style.top = r.top + 'px';
      panel.style.maxHeight = 'calc(100vh - 16px)';
      try { head.setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
    });
    head.addEventListener('pointermove', function (ev) {
      if (!drag) return;
      var x = ev.clientX - drag.dx, y = ev.clientY - drag.dy;
      x = Math.max(4, Math.min(window.innerWidth - 90, x));
      y = Math.max(4, Math.min(window.innerHeight - 44, y));
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    });
    function end(ev) {
      if (!drag) return;
      drag = null;
      try { head.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
  }

  /* ------------------------------------------------------------------ 样式 */
  var CSS = [
    '#ew-tr-root,#ew-tr-root *{box-sizing:border-box}',
    '#ew-tr-root{position:fixed;inset:0;z-index:2147483600;pointer-events:none;font-family:"Microsoft YaHei","PingFang SC","Segoe UI",system-ui,sans-serif;font-size:13px;line-height:1.45;color:#eadfce;-webkit-font-smoothing:antialiased;text-align:left}',
    '#ew-tr-root button,#ew-tr-root input{font-family:inherit;font-size:13px;line-height:1.2;margin:0;letter-spacing:normal;text-transform:none;min-width:0;box-shadow:none;text-shadow:none}',
    /* 侧边悬浮标签 */
    '#ew-tr-fab{pointer-events:auto;position:absolute;right:0;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;align-items:center;gap:3px;padding:10px 7px 9px;border:1px solid #6b4f30;border-right:0;border-radius:10px 0 0 10px;background:linear-gradient(180deg,#2c1e15,#19110c);color:#f0c14b;cursor:pointer;box-shadow:-4px 0 16px rgba(0,0,0,.5);opacity:.85;transition:opacity .15s,background .15s,color .15s;z-index:1}',
    '#ew-tr-fab:hover{opacity:1;background:linear-gradient(180deg,#3d2a1b,#221710);color:#ffd97a}',
    '#ew-tr-fab .ew-tr-fab-ico{font-size:15px;line-height:1}',
    '#ew-tr-fab .ew-tr-fab-txt{writing-mode:vertical-rl;letter-spacing:4px;font-weight:700;font-size:13px}',
    '#ew-tr-fab .ew-tr-fab-key{font-size:9px;opacity:.65;letter-spacing:1px}',
    /* 面板 */
    '#ew-tr-panel{pointer-events:auto;position:absolute;top:60px;right:24px;width:508px;max-width:calc(100vw - 24px);max-height:calc(100vh - 90px);display:flex;flex-direction:column;background:linear-gradient(180deg,rgba(29,22,17,.985),rgba(16,12,10,.985));border:1px solid #6b4f30;border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,.68),inset 0 0 0 1px rgba(255,160,80,.06);overflow:hidden}',
    '#ew-tr-panel[hidden]{display:none}',
    '#ew-tr-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 10px 10px 14px;background:linear-gradient(90deg,rgba(255,120,40,.18),rgba(255,120,40,0));border-bottom:1px solid #3d2d1f;cursor:move;user-select:none;flex:none}',
    '#ew-tr-head .ew-tr-title{display:flex;align-items:baseline;gap:8px;font-size:15px;font-weight:700;color:#f6c86a;letter-spacing:1px}',
    '#ew-tr-head .ew-tr-title small{font-weight:400;font-size:11px;color:#a38b6b;letter-spacing:.4px}',
    '#ew-tr-head button{background:transparent;border:1px solid transparent;color:#c9b59a;width:28px;height:28px;border-radius:7px;cursor:pointer;font-size:14px;padding:0}',
    '#ew-tr-head button:hover{background:#3a2a1d;color:#fff;border-color:#6b4f30}',
    '#ew-tr-tabs{display:flex;gap:4px;padding:8px 12px 0;border-bottom:1px solid #3d2d1f;flex:none}',
    '#ew-tr-tabs button{flex:1;padding:8px 0 7px;background:transparent;border:1px solid transparent;border-bottom:0;border-radius:8px 8px 0 0;color:#b7a48c;cursor:pointer;font-weight:700;letter-spacing:2px;position:relative;top:1px}',
    '#ew-tr-tabs button:hover{color:#f0c14b;background:rgba(255,140,60,.07)}',
    '#ew-tr-tabs button.on{color:#ffd27a;background:#241a14;border-color:#5b4630;box-shadow:0 -2px 0 #ff8a3c inset}',
    '#ew-tr-body{padding:12px 14px 14px;overflow-y:auto;flex:1 1 auto;min-height:140px}',
    '#ew-tr-body::-webkit-scrollbar,.ew-tr-items::-webkit-scrollbar{width:8px}',
    '#ew-tr-body::-webkit-scrollbar-thumb,.ew-tr-items::-webkit-scrollbar-thumb{background:#4a3826;border-radius:4px}',
    '#ew-tr-body::-webkit-scrollbar-track,.ew-tr-items::-webkit-scrollbar-track{background:transparent}',
    '#ew-tr-root .ew-tr-tip{font-size:12px;color:#a89883;line-height:1.6;margin:0 0 10px}',
    '#ew-tr-root .ew-tr-tip b{color:#f0c14b}',
    '#ew-tr-root .ew-tr-sec{font-size:12px;color:#c8a46a;letter-spacing:1.5px;margin:14px 0 6px;font-weight:700}',
    '#ew-tr-root .ew-tr-card{background:rgba(255,255,255,.025);border:1px solid #3a2c20;border-radius:10px;padding:9px 10px 10px;margin-bottom:8px}',
    '#ew-tr-root .ew-tr-cardhead{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:7px}',
    '#ew-tr-root .ew-tr-fname{font-weight:700;color:#f3e7d3;font-size:14px}',
    '#ew-tr-root .ew-tr-fname small{font-weight:400;color:#9a866d;font-size:11px;margin-left:5px}',
    '#ew-tr-root .ew-tr-cur{color:#b7a48c;font-size:12px;white-space:nowrap}',
    '#ew-tr-root .ew-tr-cur b{color:#f0c14b;font-size:13px;font-variant-numeric:tabular-nums}',
    '#ew-tr-root .ew-tr-ctl{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
    '#ew-tr-root input{flex:1 1 150px;min-width:110px;height:30px;padding:0 9px;background:#120e0b;border:1px solid #4d3a28;border-radius:7px;color:#f3e7d3;outline:none;font-variant-numeric:tabular-nums}',
    '#ew-tr-root input:focus{border-color:#ff8a3c;box-shadow:0 0 0 2px rgba(255,138,60,.18)}',
    '#ew-tr-root input::placeholder{color:#6f5d49}',
    '#ew-tr-root .ew-tr-btn{height:30px;padding:0 10px;background:#2a2019;border:1px solid #5b4630;border-radius:7px;color:#e6d6bd;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s}',
    '#ew-tr-root .ew-tr-btn:hover{background:#3b2c20;border-color:#8a6a42;color:#fff}',
    '#ew-tr-root .ew-tr-btn:active{transform:translateY(1px)}',
    '#ew-tr-root .ew-tr-btn:disabled{opacity:.4;cursor:default;transform:none}',
    '#ew-tr-root .ew-tr-btn.primary{background:linear-gradient(180deg,#d07a34,#9c4f1d);border-color:#e0924a;color:#fff8ee;font-weight:700}',
    '#ew-tr-root .ew-tr-btn.primary:hover{background:linear-gradient(180deg,#e58a40,#b05c24)}',
    '#ew-tr-root .ew-tr-note{margin-top:6px;font-size:11.5px;color:#d9a05a}',
    '#ew-tr-root .ew-tr-bulk{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px;font-size:12px;color:#b7a48c}',
    '#ew-tr-root .ew-tr-bulk input{flex:1 1 110px;min-width:90px}',
    '#ew-tr-root .ew-tr-list{border:1px solid #3a2c20;border-radius:10px;overflow:hidden;background:rgba(0,0,0,.2)}',
    '#ew-tr-root .ew-tr-items{max-height:44vh;overflow-y:auto}',
    '#ew-tr-root .ew-tr-item{display:flex;align-items:center;gap:8px;padding:5px 8px;border-bottom:1px solid rgba(90,70,48,.35)}',
    '#ew-tr-root .ew-tr-item:last-child{border-bottom:0}',
    '#ew-tr-root .ew-tr-item[hidden]{display:none}',
    '#ew-tr-root .ew-tr-iname{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}',
    '#ew-tr-root .ew-tr-ititle{color:#eadfce;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#ew-tr-root .ew-tr-iid{color:#7d6b55;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#ew-tr-root .ew-tr-icur{flex:0 0 auto;width:76px;text-align:right;color:#f0c14b;font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#ew-tr-root .ew-tr-item input{flex:0 0 84px;min-width:0;width:84px;height:26px;padding:0 6px;font-size:12px}',
    '#ew-tr-root .ew-tr-item .ew-tr-btn{height:26px;padding:0 8px;font-size:12px}',
    '#ew-tr-root .ew-tr-skills{max-height:46vh;overflow-y:auto;margin-bottom:4px}',
    '#ew-tr-root .ew-tr-skill .ew-tr-lvcur{flex:0 0 58px;width:58px;font-size:12px}',
    '#ew-tr-root .ew-tr-skill input{flex:0 0 58px;width:58px}',
    '#ew-tr-root .ew-tr-skill .ew-tr-btn{padding:0 7px}',
    '#ew-tr-root .ew-tr-sec .ew-tr-dim{margin-left:8px;font-weight:400;letter-spacing:0;color:#9a866d}',
    '#ew-tr-root .ew-tr-potion-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:8px;color:#cbb89e;font-size:13px}',
    '#ew-tr-root .ew-tr-potion-head b{color:#f0c14b}',
    '#ew-tr-root .ew-tr-dim{color:#9a866d;font-size:12px}',
    '#ew-tr-root .ew-tr-chips{display:flex;flex-wrap:wrap;gap:6px;min-height:26px;margin-bottom:4px}',
    '#ew-tr-root .ew-tr-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;background:rgba(255,150,60,.1);border:1px solid #5b4630;border-radius:999px;font-size:12px}',
    '#ew-tr-root .ew-tr-chip b{color:#ffd27a;font-weight:600}',
    '#ew-tr-root .ew-tr-chip i{font-style:normal;color:#b7a48c;font-variant-numeric:tabular-nums}',
    '#ew-tr-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-top:1px solid #3d2d1f;background:rgba(0,0,0,.24);flex:none}',
    '#ew-tr-status{font-size:12px;color:#c9b59a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:0}',
    '#ew-tr-status.ok{color:#9fd88a}',
    '#ew-tr-status.warn{color:#f0a05a}',
    '#ew-tr-foot .ew-tr-foot-btns{display:flex;gap:6px;flex:none}',
    '#ew-tr-foot .ew-tr-btn{height:27px;padding:0 9px;font-size:12px}'
  ].join('\n');

  var SKELETON = [
    '<button id="ew-tr-fab" type="button" title="打开 / 关闭修改器 (F8)">',
    '  <span class="ew-tr-fab-ico">🔥</span><span class="ew-tr-fab-txt">修改器</span><span class="ew-tr-fab-key">F8</span>',
    '</button>',
    '<div id="ew-tr-panel" hidden>',
    '  <div id="ew-tr-head">',
    '    <div class="ew-tr-title"><span>🔥 余烬修改器</span><small>The Ash Remembers · v' + VERSION + '</small></div>',
    '    <button type="button" data-act="close" title="关闭 (F8)">✕</button>',
    '  </div>',
    '  <div id="ew-tr-tabs">',
    '    <button type="button" data-act="tab" data-tab="res">资源</button>',
    '    <button type="button" data-act="tab" data-tab="levels">等级</button>',
    '    <button type="button" data-act="tab" data-tab="crates">宝箱</button>',
    '    <button type="button" data-act="tab" data-tab="items">物品</button>',
    '    <button type="button" data-act="tab" data-tab="potions">药瓶</button>',
    '  </div>',
    '  <div id="ew-tr-body"></div>',
    '  <div id="ew-tr-foot">',
    '    <span id="ew-tr-status">就绪</span>',
    '    <span class="ew-tr-foot-btns"><button type="button" class="ew-tr-btn" data-act="undo">撤销</button><button type="button" class="ew-tr-btn" data-act="save">保存</button></span>',
    '  </div>',
    '</div>'
  ].join('\n');

  /* ------------------------------------------------------------------ 启动 */
  function boot() {
    if (document.getElementById('ew-tr-root')) return;
    if (!document.body) { setTimeout(boot, 50); return; }

    var st = document.createElement('style');
    st.id = 'ew-tr-style';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);

    var root = document.createElement('div');
    root.id = 'ew-tr-root';
    root.innerHTML = SKELETON;
    document.body.appendChild(root);

    /* 事件：面板内的点击 / 输入不要冒泡到游戏 */
    root.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
      if (!btn || !root.contains(btn)) return;
      ev.preventDefault();
      ev.stopPropagation();
      handleAct(btn.dataset.act, btn);
    });
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu'].forEach(function (t) {
      root.addEventListener(t, function (ev) { ev.stopPropagation(); });
    });
    root.addEventListener('keydown', onKeydown, true);
    root.addEventListener('keyup', function (ev) { ev.stopPropagation(); }, true);
    root.addEventListener('keypress', function (ev) { ev.stopPropagation(); }, true);
    root.addEventListener('input', onInput);
    var panel = $('#ew-tr-panel', root);
    panel.addEventListener('wheel', function (ev) { ev.stopPropagation(); }, { passive: true });
    bindDrag(panel, $('#ew-tr-head', root));

    /* 全局快捷键：F8 开关，Esc 关闭 */
    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'F8' && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        toggle();
        return;
      }
      if (ev.key === 'Escape' && state.open) {
        /* 游戏自己的弹窗优先：有游戏模态框时不抢 Esc */
        var gameModal = document.querySelector('#modal-root .modal-bg, #modal-root .modal, .modal-bg');
        if (gameModal) return;
        ev.preventDefault();
        ev.stopPropagation();
        toggle(false);
      }
    }, true);

    syncCap();
    updateUndoBtn();
    renderTab();
    if (bridge()) setStatus('修改器 v' + VERSION + ' 已就绪 · 按 F8 打开/关闭');
    else setStatus('未找到游戏桥接 __EW_TR，请重新运行 trainer/install.py install', 'warn');

    setInterval(function () { if (state.open) refreshLive(); }, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
