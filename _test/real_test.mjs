/* 真机验证 v1.1.0：用独立 --profil 启动真实游戏（不影响正在运行的存档），通过 CDP 验证修改器
 * 全部操作都通过 window.__EW_TR 桥接访问游戏闭包内部对象 */
import { spawn, execSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXE = 'C:/game/The.Ash.Remembers/game/EMBERWAKE.exe';
const PORT = 9223;
const profile = path.join(os.tmpdir(), 'ewtr-real-' + Date.now());
fs.mkdirSync(profile, { recursive: true });
// 把真实存档复制到测试 profile（游戏会从这里加载）
const realSave = path.join(process.env.APPDATA, 'EMBERWAKE', 'emberwake-save.json');
fs.copyFileSync(realSave, path.join(profile, 'emberwake-save.json'));
const shotDir = 'C:/game/The.Ash.Remembers/trainer/_test';

const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;
delete cleanEnv.NODE_OPTIONS;
const game = spawn(EXE, [`--profil=${profile}`, '--kein-steam', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu', '--disable-gpu-sandbox', '--in-process-gpu', '--disable-software-rasterizer'], { stdio: 'ignore', detached: false, env: cleanEnv });

let ws, id = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((res, rej) => { const mid = ++id; pending.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method, params })); });
}
async function evalJS(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails));
  return r.result.value;
}
async function waitFor(fn, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { try { if (await fn()) return true; } catch (e) {} await sleep(250); }
  return false;
}
const results = [];
function check(name, cond, extra = '') { results.push({ name, ok: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  → ' + extra : '')); }

try {
  let target = null;
  const found = await waitFor(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && /emberwake:\/\/game\/index\.html/.test(t.url));
      return !!target;
    } catch (e) { return false; }
  }, 40000);
  if (!found) throw new Error('未找到游戏页面 target');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
  };
  ws.onclose = () => console.log('  [ws closed]');
  await send('Runtime.enable');
  try { await send('Page.enable'); } catch (e) {}

  // 等游戏完成 init（存档载入 + 修改器就绪 + 桥接可用）
  const ready = await waitFor(async () => await evalJS('(function(){ try { return !!(window.__EW_TRAINER__ && window.__EW_TR && window.__EW_TR.S && window.__EW_TR.S.skills && document.getElementById("ew-tr-fab")); } catch(e){ return false; } })()'), 40000);
  check('真实游戏加载了修改器与桥接', ready);
  check('真实存档已载入 (桥接 S.skills 存在)', await evalJS('!!(window.__EW_TR.S && window.__EW_TR.S.skills)'));
  check('药瓶上限补丁已注入 (capPatched)', await evalJS('window.__EW_TR.capPatched === true'), 'capPatched=' + await evalJS('String(window.__EW_TR.capPatched)'));
  check('无脚本加载错误 (pflichtFehler===0)', await evalJS('(typeof pflichtFehler !== "undefined" ? pflichtFehler : 0) === 0'), 'pflichtFehler=' + await evalJS('typeof pflichtFehler !== "undefined" ? pflichtFehler : "n/a"'));

  // 打开面板
  await evalJS('window.dispatchEvent(new KeyboardEvent("keydown", {key:"F8", bubbles:true})); true');
  await sleep(300);
  check('F8 打开修改器面板', await evalJS('document.getElementById("ew-tr-panel").hidden === false'));

  // 宝箱页：数量与名称本地化
  await evalJS('document.querySelector("#ew-tr-tabs [data-tab=crates]").click(); true');
  await sleep(300);
  const crateRows = await evalJS('Array.prototype.map.call(document.querySelectorAll("#ew-tr-body [data-inv-row]"), function(r){return r.dataset.invRow + ":" + r.querySelector(".ew-tr-ititle").textContent;})');
  const crateIds = await evalJS('(function(){var g=window.__EW_TR; var o={}, a=[]; [g.CRATES||{}, g.SP_TRUHE_STUFE||{}].forEach(function(m){Object.keys(m).forEach(function(k){ if(!o[k]){o[k]=1;a.push(k);} });}); return a;})()');
  console.log('  宝箱行示例:', crateRows.slice(0, 6).join(' | '));
  check('宝箱页列出全部宝箱', crateRows.length === crateIds.length && crateRows.length >= 12, 'rows=' + crateRows.length + ' expected=' + crateIds.length);
  const gameLang = await evalJS('window.__EW_TR.S.lang || "?"');
  const namesOk = crateRows.every(s => { const [id, ...rest] = s.split(':'); const nm = rest.join(':').trim(); return nm.length > 0 && nm !== id && nm.indexOf('_') < 0; });
  check('宝箱名称已按游戏语言本地化 (lang=' + gameLang + ')', namesOk && (gameLang === 'zhs' ? crateRows.some(s => /[\u4e00-\u9fff]/.test(s)) : true), crateRows.slice(0, 3).join(' | '));

  // 资源页：金币 1234567
  await evalJS('document.querySelector("#ew-tr-tabs [data-tab=res]").click(); true');
  await sleep(250);
  const topBefore = await evalJS('((document.querySelector("#tb-currencies")||{}).textContent||"").slice(0,120)');
  const goldAtSet = await evalJS(`(function(){var i=document.querySelector('[data-input="field"][data-field="gold"]'); i.value='250000000'; document.querySelector('[data-act="set-field"][data-field="gold"]').click(); var S=window.__EW_TR.S; return {gold:S.gold, coins:S.inventory.coins};})()`);
  await sleep(400);
  check('金币设为 250000000（gold 与 inventory.coins 同步）', goldAtSet.gold === 250000000 && goldAtSet.coins === 250000000, 'gold=' + goldAtSet.gold + ' coins=' + goldAtSet.coins);
  const topAfter = await evalJS('((document.querySelector("#tb-currencies")||{}).textContent||"").slice(0,120)');
  check('顶栏金币同步刷新 (250.xx M)', /25[01][.,]\d{2}\s*M/.test(topAfter) && topAfter !== topBefore, 'before=' + topBefore.slice(0, 60) + ' | after=' + topAfter.slice(0, 80));

  // 其余资源
  await evalJS(`(function(){ var set=function(f,v){var i=document.querySelector('[data-input="field"][data-field="'+f+'"]'); i.value=v; document.querySelector('[data-act="set-field"][data-field="'+f+'"]').click();}; set('huntPts','234567'); set('eventMarks','34567'); set('soot','45678'); set('rebirths','9'); return true; })()`);
  await sleep(400);
  const sv = await evalJS('(function(){var S=window.__EW_TR.S; return {huntPts:S.huntPts, eventMarks:S.eventMarks, soot:S.rebirth&&S.rebirth.soot, rebirths:S.rebirth&&S.rebirth.rebirths};})()');
  check('狩猎点数=234567', sv.huntPts === 234567, 'huntPts=' + sv.huntPts);
  check('余烬印记=34567', sv.eventMarks === 34567, 'eventMarks=' + sv.eventMarks);
  check('烬灰=45678', sv.soot === 45678, 'soot=' + sv.soot);
  check('灰劫次数=9', sv.rebirths === 9, 'rebirths=' + sv.rebirths);

  // 宝箱：全部设为 321
  await evalJS('document.querySelector("#ew-tr-tabs [data-tab=crates]").click(); true');
  await sleep(250);
  await evalJS(`(function(){var i=document.querySelector('[data-input="bulk-crates"]'); i.value='321'; document.querySelector('[data-act="set-all-crates"]').click(); return true;})()`);
  await sleep(400);
  check('全部宝箱=321', await evalJS(`(function(){var g=window.__EW_TR, S=g.S, o={}, a=[]; [g.CRATES||{}, g.SP_TRUHE_STUFE||{}].forEach(function(m){Object.keys(m).forEach(function(k){ if(!o[k]){o[k]=1;a.push(k);} });}); return a.every(function(id){return S.inventory[id]===321;});})()`), 'wooden_crate=' + await evalJS('window.__EW_TR.S.inventory.wooden_crate'));

  // 物品页：行数、搜索、单项设置 ash=88888
  await evalJS('document.querySelector("#ew-tr-tabs [data-tab=items]").click(); true');
  await sleep(300);
  const itemRows = await evalJS('document.querySelectorAll("#ew-tr-body [data-inv-row]").length');
  const invKinds = await evalJS('Object.keys(window.__EW_TR.S.inventory).filter(function(k){return k!=="coins";}).length');
  check('物品页行数=背包种类数', itemRows === invKinds, 'rows=' + itemRows + ' kinds=' + invKinds);
  await evalJS(`(function(){var i=document.querySelector('[data-input="item-search"]'); i.value='ash'; i.dispatchEvent(new Event('input',{bubbles:true})); return true;})()`);
  await sleep(200);
  const visAfterSearch = await evalJS('Array.prototype.filter.call(document.querySelectorAll("#ew-tr-body [data-inv-row]"), function(r){return !r.hidden;}).length');
  check('物品搜索过滤生效', visAfterSearch > 0 && visAfterSearch < itemRows, 'visible=' + visAfterSearch + '/' + itemRows);
  await evalJS(`(function(){var i=document.querySelector('[data-input="item-search"]'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true})); return true;})()`);
  await sleep(150);
  const ashAtSet = await evalJS(`(function(){var r=document.querySelector('[data-inv-row="ash"]'); if(!r) return {err:'no-row'}; r.querySelector('input').value='88888'; r.querySelector('[data-act="set-inv"]').click(); return {ash: window.__EW_TR.S.inventory.ash};})()`);
  await sleep(300);
  check('物品 ash=88888', ashAtSet.ash === 88888, 'ash=' + ashAtSet.ash + ' (当前实时=' + await evalJS('window.__EW_TR.S.inventory.ash') + ')');

  // 等级页：真实技能 xp → 等级换算
  await evalJS('document.querySelector("#ew-tr-tabs [data-tab=levels]").click(); true');
  await sleep(350);
  const lvRows = await evalJS('document.querySelectorAll("#ew-tr-body [data-skill-row]").length');
  const lvKeys = await evalJS('Object.keys(window.__EW_TR.S.skills).length');
  check('等级页列出全部技能', lvRows === lvKeys && lvRows >= 20, `rows=${lvRows} skills=${lvKeys}`);
  const lvNames = await evalJS('Array.prototype.map.call(document.querySelectorAll("#ew-tr-body [data-skill-row] .ew-tr-ititle"), function(e){return e.textContent;}).slice(0,6)');
  console.log('  技能名示例:', lvNames.join(' | '));
  check('技能名称已按游戏语言本地化', lvNames.every(n => n && n.indexOf('_') < 0 && /[A-Za-z\u4e00-\u9fff]/.test(n)), lvNames.join(' | '));
  check('等级显示与游戏自身 skillLevel/skillCap 一致', await evalJS(`(function(){var g=window.__EW_TR; var el=document.querySelector('[data-live-lv="mining"]'); return el.textContent === (g.skillLevel('mining') + '/' + g.skillCap('mining'));})()`), await evalJS(`document.querySelector('[data-live-lv="mining"]').textContent + ' vs ' + window.__EW_TR.skillLevel('mining') + '/' + window.__EW_TR.skillCap('mining')`));
  const lvSnap = await evalJS('JSON.stringify(Object.keys(window.__EW_TR.S.skills).reduce(function(o,k){o[k]=window.__EW_TR.S.skills[k].xp;return o;},{}))');
  const lvSnapLv = await evalJS('JSON.stringify(Object.keys(window.__EW_TR.S.skills).reduce(function(o,k){o[k]=window.__EW_TR.skillLevel(k);return o;},{}))');

  // 单项：采矿设为 50 级
  const miningSet = await evalJS(`(function(){var g=window.__EW_TR; var r=document.querySelector('[data-skill-row="mining"]'); r.querySelector('input').value='50'; r.querySelector('[data-act="set-skill"]').click(); return {lv:g.skillLevel('mining'), xp:g.S.skills.mining.xp, want:g.xpForLevel(50)};})()`);
  await sleep(300);
  check('单项设置 采矿=50 级（xp 精确等于 xpForLevel(50)）', miningSet.lv === 50 && miningSet.xp === miningSet.want, JSON.stringify(miningSet));
  check('等级行实时显示 50/100', await evalJS(`document.querySelector('[data-live-lv="mining"]').textContent === '50/100'`), await evalJS(`document.querySelector('[data-live-lv="mining"]').textContent`));

  // 全部设为 77 级
  await evalJS(`(function(){var i=document.querySelector('[data-input="bulk-levels"]'); i.value='77'; document.querySelector('[data-act="set-all-levels"]').click(); return true;})()`);
  await sleep(700);
  check('全部技能设为 77 级', await evalJS(`(function(){var g=window.__EW_TR; return Object.keys(g.S.skills).every(function(id){return g.skillLevel(id) === 77;});})()`), await evalJS(`(function(){var g=window.__EW_TR; return Object.keys(g.S.skills).map(function(id){return id+':'+g.skillLevel(id);}).slice(0,5).join(',');})()`));
  check('分组总计实时刷新', await evalJS(`/^总计 \\d+$/.test(document.querySelector('[data-live-gsum="gather"]').textContent)`), await evalJS(`document.querySelector('[data-live-gsum="gather"]').textContent`));

  // 撤销全部 77 → 回到快照（采矿=50，其余原值）
  await evalJS('document.querySelector("#ew-tr-foot [data-act=undo]").click(); true');
  await sleep(300);
  check('撤销全部等级修改', await evalJS(`(function(){var g=window.__EW_TR, o=JSON.parse(${JSON.stringify(lvSnapLv)}); if(g.skillLevel('mining') !== 50) return false; return Object.keys(g.S.skills).every(function(k){ if(k === 'mining') return true; var d=g.skillLevel(k)-o[k]; return d >= 0 && d <= 2 && g.skillLevel(k) !== 77; });})()`), 'mining=' + await evalJS(`window.__EW_TR.skillLevel('mining')`) + ' melee=' + await evalJS(`window.__EW_TR.skillLevel('melee')`));

  // 全部满级 → 100，再撤销
  await evalJS('document.querySelector("[data-act=max-all-levels]").click(); true');
  await sleep(400);
  check('全部满级(100)', await evalJS(`(function(){var g=window.__EW_TR; return Object.keys(g.S.skills).every(function(id){return g.skillLevel(id) === g.skillCap(id);});})()`), await evalJS(`(function(){var g=window.__EW_TR; return Object.keys(g.S.skills).map(function(id){return id+':'+g.skillLevel(id);}).slice(0,5).join(',');})()`));
  await evalJS('document.querySelector("#ew-tr-foot [data-act=undo]").click(); true');
  await sleep(300);
  check('撤销全部满级', await evalJS(`(function(){var g=window.__EW_TR, o=JSON.parse(${JSON.stringify(lvSnapLv)}); if(g.skillLevel('mining') !== 50) return false; return Object.keys(g.S.skills).every(function(k){ if(k === 'mining') return true; var d=g.skillLevel(k)-o[k]; return d >= 0 && d <= 2 && g.skillLevel(k) !== 100; });})()`), 'mining=' + await evalJS(`window.__EW_TR.skillLevel('mining')`) + ' melee=' + await evalJS(`window.__EW_TR.skillLevel('melee')`));

  // 单项「满级」按钮（炼金 alchemy → 100）
  await evalJS('document.querySelector("[data-skill-row=alchemy] [data-act=max-skill]").click(); true');
  await sleep(300);
  check('单项满级按钮：alchemy=100', await evalJS(`window.__EW_TR.skillLevel('alchemy') === 100`), 'lv=' + await evalJS(`window.__EW_TR.skillLevel('alchemy')`));
  await evalJS('document.querySelector("#ew-tr-foot [data-act=undo]").click(); true');
  await sleep(300);
  check('撤销单项满级', await evalJS(`(function(){var g=window.__EW_TR, o=JSON.parse(${JSON.stringify(lvSnap)}); return g.S.skills.alchemy.xp === o.alchemy;})()`), 'alchemy lv=' + await evalJS(`window.__EW_TR.skillLevel('alchemy')`));
  // 截图：等级页（保留 采矿=50 状态）
  await sleep(700);
  const shotLv = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, 'shot-real-levels.png'), Buffer.from(shotLv.data, 'base64'));

  // 药瓶页
  await evalJS('document.querySelector("#ew-tr-tabs [data-tab=potions]").click(); true');
  await sleep(300);
  const baseInfo = await evalJS('(function(){var g=window.__EW_TR; return {active:g.traenkeAktiv().length, nonPotion:Object.keys(g.S.boosts||{}).filter(function(id){return g.S.boosts[id]>Date.now() && g.BOOSTS[id] && g.BOOSTS[id].glyph!=="potion";})};})()');
  console.log('  初始生效:', JSON.stringify(baseInfo));

  // 清空已有药水效果，记录基线（可能残留 auftrags_segen 等非药水增益）
  await evalJS('document.querySelector("[data-act=potion-clear]").click(); true');
  await sleep(300);
  const base = await evalJS('window.__EW_TR.traenkeAktiv().length');
  check('清除药水效果后非药水增益保留', baseInfo.nonPotion.every(id => true) && await evalJS(`(function(){var g=window.__EW_TR; return ${JSON.stringify(baseInfo.nonPotion)}.every(function(id){return g.S.boosts[id] > Date.now();});})()`), 'baseline active=' + base);
  check('清除药水后无药水类增益生效', await evalJS('(function(){var g=window.__EW_TR, S=g.S, B=g.BOOSTS, now=Date.now(); return Object.keys(S.boosts||{}).every(function(id){ var b=B[id]; return !(S.boosts[id] > now && b && b.glyph === "potion" && (b.amt||0) >= 0); });})()'), 'baseline active=' + base);

  // 上限设为 99
  await evalJS(`(function(){var i=document.querySelector('[data-input="potion-cap"]'); i.value='99'; document.querySelector('[data-act="cap-apply"]').click(); return true;})()`);
  await sleep(350);
  check('药瓶上限补丁成功(99)', await evalJS('window.__ewTrankCap && window.__ewTrankCap() === 99'), await evalJS('document.getElementById("ew-tr-status").textContent'));

  // 真实调用 useBoost：每种类型选最强的一瓶（游戏有"同类只留最强"规则），共 6 种类型
  const drinkRes = await evalJS(`(function(){
    var g=window.__EW_TR, S=g.S, B=g.BOOSTS, now=Date.now();
    var potions=Object.keys(B).filter(function(id){var b=B[id]; return b && b.dur>0 && b.glyph==='potion' && (b.amt||0)>=0;});
    var byKind={};
    potions.forEach(function(id){ var b=B[id]; if(!byKind[b.kind] || (b.amt||0) > (B[byKind[b.kind]].amt||0)) byKind[b.kind]=id; });
    var ids=Object.keys(byKind).map(function(k){return byKind[k];});
    var out=[];
    ids.forEach(function(id){
      S.inventory[id]=Math.max(1, S.inventory[id]||0);
      var ret=g.useBoost(id);
      out.push({id:id, ok: ret !== false && S.boosts[id] > Date.now()});
    });
    return {list: out, active: g.traenkeAktiv().length};
  })()`);
  console.log('  useBoost 结果:', drinkRes.list.map(x => x.id + '=' + (x.ok ? 'ok' : 'FAIL')).join(', '));
  const okDrinks = drinkRes.list.filter(x => x.ok).length;
  check('上限 99 后真实 useBoost 同时生效 ' + okDrinks + ' 种药水（> 默认 3）', okDrinks === drinkRes.list.length && okDrinks > 3 && drinkRes.active === base + okDrinks, `ok=${okDrinks}/${drinkRes.list.length} active=${drinkRes.active} baseline=${base}`);
  await sleep(800);
  const shown = await evalJS('document.getElementById("ew-tr-potion-count").textContent');
  check('面板实时显示生效数量', shown === String(drinkRes.active), 'shown=' + shown + ' real=' + drinkRes.active);

  // 「背包药水全部生效」：给全部 13 种药水补库存后点击按钮
  await evalJS(`(function(){var g=window.__EW_TR, S=g.S, B=g.BOOSTS; Object.keys(B).forEach(function(id){var b=B[id]; if(b && b.dur>0 && b.glyph==='potion' && (b.amt||0)>=0) S.inventory[id]=Math.max(1, S.inventory[id]||0);}); return true;})()`);
  await sleep(150);
  await evalJS('document.querySelector("[data-act=potion-activate-all]").click(); true');
  await sleep(400);
  const allActive = await evalJS('window.__EW_TR.traenkeAktiv().length');
  const potionKinds = await evalJS(`(function(){var B=window.__EW_TR.BOOSTS; return Object.keys(B).filter(function(id){var b=B[id]; return b && b.dur>0 && b.glyph==='potion' && (b.amt||0)>=0;}).length;})()`);
  check('背包药水全部生效（全部 ' + potionKinds + ' 种药水同时生效）', allActive === potionKinds + base, 'active=' + allActive + ' potions=' + potionKinds + ' baseline=' + base);
  await sleep(600);
  const shown2 = await evalJS('document.getElementById("ew-tr-potion-count").textContent');
  check('面板显示全部生效数量', shown2 === String(allActive), 'shown=' + shown2 + ' real=' + allActive);

  // 截图
  await sleep(300);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, 'shot-real.png'), Buffer.from(shot.data, 'base64'));
  console.log('  截图已保存 shot-real.png');

  // 验证落盘：profile 里的 emberwake-save.json（main.js 延迟约 6 秒镜像写入）
  console.log('  等待镜像存档写入（约 7.5 秒）…');
  await sleep(7500);
  const savedFile = path.join(profile, 'emberwake-save.json');
  const disk = JSON.parse(fs.readFileSync(savedFile, 'utf8'));
  check('镜像存档已落盘：金币≥250000000（含游戏自然增长）', disk.gold >= 250000000 && disk.gold < 250000000 + 5000000 && disk.inventory.coins === disk.gold, 'disk.gold=' + disk.gold + ' coins=' + (disk.inventory && disk.inventory.coins));
  check('镜像存档已落盘：狩猎点数=234567 / 余烬印记≥34567', disk.huntPts === 234567 && disk.eventMarks >= 34567 && disk.eventMarks < 34567 + 200000, `huntPts=${disk.huntPts} eventMarks=${disk.eventMarks}`);
  check('镜像存档已落盘：烬灰=45678 / 灰劫=9', disk.rebirth && disk.rebirth.soot === 45678 && disk.rebirth.rebirths === 9, JSON.stringify(disk.rebirth && { soot: disk.rebirth.soot, rebirths: disk.rebirth.rebirths }));
  check('镜像存档已落盘：宝箱=321 / ash≥88888', disk.inventory && disk.inventory.wooden_crate === 321 && disk.inventory.ash >= 88888 && disk.inventory.ash < 88888 + 5000, `crate=${disk.inventory && disk.inventory.wooden_crate} ash=${disk.inventory && disk.inventory.ash}`);
  check('镜像存档已落盘：采矿等级=50（xp 已写入）', disk.skills && disk.skills.mining && disk.skills.mining.xp === miningSet.want, `disk.mining.xp=${disk.skills && disk.skills.mining && disk.skills.mining.xp} want=${miningSet.want}`);
  const diskPotions = await evalJS(`(function(){var g=window.__EW_TR, B=g.BOOSTS; return Object.keys(B).filter(function(id){var b=B[id]; return b && b.dur>0 && b.glyph==='potion' && (b.amt||0)>=0;});})()`);
  const diskBoostOk = diskPotions.every(id => disk.boosts && disk.boosts[id] > Date.now());
  check('镜像存档已落盘：13 种药水生效记录', diskBoostOk, 'boosts=' + Object.keys(disk.boosts || {}).length);

  // 恢复默认上限 3 → 清除药水 → 真实 useBoost 第 (3 - base + 1) 瓶被拦截
  await evalJS('document.querySelector("[data-act=cap-reset]").click(); true');
  await sleep(350);
  check('恢复药瓶上限 3', await evalJS('window.__ewTrankCap() === 3'), await evalJS('document.getElementById("ew-tr-status").textContent'));
  await evalJS('document.querySelector("[data-act=potion-clear]").click(); true');
  await sleep(350);
  const cap3 = await evalJS(`(function(){
    var g=window.__EW_TR, S=g.S, B=g.BOOSTS;
    var base=g.traenkeAktiv().length;
    var potions=Object.keys(B).filter(function(id){var b=B[id]; return b && b.dur>0 && b.glyph==='potion' && (b.amt||0)>=0;});
    var byKind={};
    potions.forEach(function(id){ var b=B[id]; if(!byKind[b.kind] || (b.amt||0) > (B[byKind[b.kind]].amt||0)) byKind[b.kind]=id; });
    var ids=Object.keys(byKind).map(function(k){return byKind[k];});
    var ok=[], blocked=null;
    ids.forEach(function(id){
      S.inventory[id]=Math.max(1, S.inventory[id]||0);
      var ret=g.useBoost(id);
      var done = ret !== false && S.boosts[id] > Date.now();
      if(done) ok.push(id); else if(!blocked) blocked=id;
    });
    return {base:base, ok:ok, blocked:blocked, active:g.traenkeAktiv().length};
  })()`);
  console.log('  上限 3 结果:', JSON.stringify(cap3));
  check('上限 3 时只允许 3 瓶生效，下一瓶被拦截', cap3.ok.length === Math.max(0, 3 - cap3.base) && cap3.blocked && cap3.active === Math.max(cap3.base, Math.min(3, cap3.base + cap3.ok.length)), `ok=${cap3.ok.length} blocked=${cap3.blocked} active=${cap3.active}`);

  const failed = results.filter(r => !r.ok);
  console.log(`\n==== 真机验证 ${results.length - failed.length}/${results.length} passed ====`);
  if (failed.length) { console.log('FAILED:', failed.map(f => f.name).join(' | ')); process.exitCode = 1; }
} catch (e) {
  console.error('REAL TEST ERROR:', e);
  process.exitCode = 1;
} finally {
  try { ws && ws.close(); } catch (e) {}
  try { execSync(`taskkill /PID ${game.pid} /T /F`, { stdio: 'ignore' }); } catch (e) {}
  await sleep(800);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
}
