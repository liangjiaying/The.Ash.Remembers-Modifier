/* CDP 驱动测试：用 Edge headless 打开 harness.html，逐项验证修改器功能 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9333;
const HARNESS = 'file:///C:/game/The.Ash.Remembers/trainer/_test/harness.html';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ewtr-'));
const shotDir = 'C:/game/The.Ash.Remembers/trainer/_test';

const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,900', HARNESS
], { stdio: 'ignore' });

let ws, id = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function evalJS(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails));
  return r.result.value;
}
async function waitFor(fn, timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await fn()) return true; } catch (e) {}
    await sleep(120);
  }
  return false;
}

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  → ' + extra : ''));
}

try {
  // 等待调试端口
  let target = null;
  await waitFor(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page' && t.url.includes('harness.html'));
      return !!target;
    } catch (e) { return false; }
  }, 15000);
  if (!target) throw new Error('未找到页面 target');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id); pending.delete(m.id);
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    }
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(600);

  // 1. 初始化
  check('页面无脚本错误(初始)', (await evalJS('window.__errors')).length === 0, JSON.stringify(await evalJS('window.__errors')));
  check('修改器已加载', await evalJS('!!window.__EW_TRAINER__ && !!document.getElementById("ew-tr-root")'));
  check('FAB 存在且面板默认隐藏', await evalJS('!!document.getElementById("ew-tr-fab") && document.getElementById("ew-tr-panel").hidden === true'));

  // 2. F8 打开
  await evalJS('window.dispatchEvent(new KeyboardEvent("keydown", {key:"F8", bubbles:true})); true');
  await sleep(150);
  check('F8 打开面板', await evalJS('document.getElementById("ew-tr-panel").hidden === false'));
  check('资源页当前值与存档一致', await evalJS(`(function(){var s=document.querySelector('[data-live="gold"]').textContent; return s === Number(S.gold).toLocaleString('en-US');})()`), await evalJS(`document.querySelector('[data-live="gold"]').textContent + ' vs ' + S.gold`));

  // 截图：资源页
  let shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, 'shot-res.png'), Buffer.from(shot.data, 'base64'));

  // 3. 金币：设为 100万
  const beforeGold = await evalJS('S.gold');
  await evalJS(`(function(){var i=document.querySelector('[data-input="field"][data-field="gold"]'); i.value='100万'; document.querySelector('[data-act="set-field"][data-field="gold"]').click(); return true;})()`);
  await sleep(80);
  check('金币设为 100万', await evalJS('S.gold === 1000000 && S.inventory.coins === 1000000'), `before=${beforeGold} after=${await evalJS('S.gold')}`);
  check('save() 被调用', await evalJS('window.__saves >= 1'), String(await evalJS('window.__saves')));

  // +1万
  await evalJS(`document.querySelector('[data-act="add-field"][data-field="gold"][data-add="10000"]').click(); true`);
  await sleep(60);
  check('金币 +1万', await evalJS('S.gold === 1010000'));

  // 4. 其它资源
  for (const [fid, val] of [['huntPts', '123456'], ['eventMarks', '8888'], ['soot', '5555'], ['rebirths', '12']]) {
    await evalJS(`(function(){var i=document.querySelector('[data-input="field"][data-field="${fid}"]'); i.value='${val}'; document.querySelector('[data-act="set-field"][data-field="${fid}"]').click(); return true;})()`);
    await sleep(50);
  }
  check('狩猎点数=123456', await evalJS('S.huntPts === 123456'));
  check('余烬印记=8888', await evalJS('S.eventMarks === 8888'));
  check('烬灰=5555', await evalJS('S.rebirth.soot === 5555'));
  check('灰劫次数=12', await evalJS('S.rebirth.rebirths === 12'));

  // 撤销一次 → 灰劫次数恢复 6
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await sleep(60);
  check('撤销：灰劫次数恢复 6', await evalJS('S.rebirth.rebirths === 6'), String(await evalJS('S.rebirth.rebirths')));

  // 5. 宝箱页
  await evalJS(`document.querySelector('#ew-tr-tabs [data-tab="crates"]').click(); true`);
  await sleep(80);
  const crateRows = await evalJS(`document.querySelectorAll('#ew-tr-body [data-inv-row]').length`);
  check('宝箱页列出全部 19 种宝箱', crateRows === 19, 'rows=' + crateRows);
  await evalJS(`(function(){var i=document.querySelector('[data-input="bulk-crates"]'); i.value='999'; document.querySelector('[data-act="set-all-crates"]').click(); return true;})()`);
  await sleep(80);
  check('全部宝箱设为 999', await evalJS(`['wooden_crate','iron_cache','veteran_chest','tyrant_hoard','astral_chest','pandemonium_hoard','event_crate','night_crate','schatztruhe','hort_chest','hort_hoard','schatztruhe_klein','truhe_schilf','truhe_kassette','truhe_schrein','truhe_reliquiar','truhe_ader','truhe_eisen','truhe_grund'].every(function(id){return S.inventory[id] === 999;})`));
  // 单项设置 wooden_crate = 5
  await evalJS(`(function(){var r=document.querySelector('[data-inv-row="wooden_crate"]'); r.querySelector('input').value='5'; r.querySelector('[data-act="set-inv"]').click(); return true;})()`);
  await sleep(60);
  check('单项设置 wooden_crate=5', await evalJS('S.inventory.wooden_crate === 5'));
  check('宝箱行实时显示更新', await evalJS(`document.querySelector('[data-live-inv="wooden_crate"]').textContent === '5'`), await evalJS(`document.querySelector('[data-live-inv="wooden_crate"]').textContent`));
  shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, 'shot-crates.png'), Buffer.from(shot.data, 'base64'));

  // 6. 物品页
  await evalJS(`document.querySelector('#ew-tr-tabs [data-tab="items"]').click(); true`);
  await sleep(80);
  const itemRows = await evalJS(`document.querySelectorAll('#ew-tr-body [data-inv-row]').length`);
  const invKeys = await evalJS(`Object.keys(S.inventory).filter(function(k){return k!=='coins';}).length`);
  check('物品页行数=背包物品种类数', itemRows === invKeys, `rows=${itemRows} keys=${invKeys}`);

  // 搜索过滤
  await evalJS(`(function(){var i=document.querySelector('[data-input="item-search"]'); i.value='ash'; i.dispatchEvent(new Event('input',{bubbles:true})); return true;})()`);
  await sleep(60);
  const vis = await evalJS(`Array.prototype.filter.call(document.querySelectorAll('#ew-tr-body .ew-tr-item'), function(r){return !r.hidden;}).map(function(r){return r.dataset.invRow;})`);
  check('搜索 ash 过滤生效', vis.length > 0 && vis.length < itemRows && vis.every(x => x.includes('ash')), `${vis.length} 项: ${vis.slice(0, 5).join(',')}`);
  await evalJS(`(function(){var i=document.querySelector('[data-input="item-search"]'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true})); return true;})()`);
  await sleep(40);

  // 单项设置 ash=77777
  await evalJS(`(function(){var r=document.querySelector('[data-inv-row="ash"]'); r.querySelector('input').value='77777'; r.querySelector('[data-act="set-inv"]').click(); return true;})()`);
  await sleep(60);
  check('单项物品 ash=77777', await evalJS('S.inventory.ash === 77777'));

  // 批量：全部物品设为 0 → 清空，再撤销
  const invSnapshot = await evalJS(`JSON.stringify(S.inventory)`);
  await evalJS(`(function(){var i=document.querySelector('[data-input="bulk-items"]'); i.value='0'; document.querySelector('[data-act="set-all-items"]').click(); return true;})()`);
  await sleep(80);
  check('全部物品设为 0（清空背包，金币保留）', await evalJS(`Object.keys(S.inventory).filter(function(k){return k!=='coins';}).length === 0 && S.inventory.coins === 1010000`));
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await sleep(80);
  check('撤销恢复全部物品', await evalJS(`(function(){var o=JSON.parse(${JSON.stringify(invSnapshot)});var a=Object.keys(S.inventory).sort();var b=Object.keys(o).sort();if(a.join('|')!==b.join('|'))return false;return a.every(function(k){return S.inventory[k]===o[k];});})()`));

  // 批量 +1000
  await evalJS(`(function(){document.querySelector('[data-act="add-all-items"][data-add="1000"]').click(); return true;})()`);
  await sleep(80);
  check('全部物品 +1000', await evalJS('S.inventory.ash === 78777 && S.inventory.wooden_crate === 1005'), `ash=${await evalJS('S.inventory.ash')} crate=${await evalJS('S.inventory.wooden_crate')}`);
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await sleep(80);
  check('撤销 +1000', await evalJS(`(function(){var o=JSON.parse(${JSON.stringify(invSnapshot)});var a=Object.keys(S.inventory).sort();var b=Object.keys(o).sort();if(a.join('|')!==b.join('|'))return false;return a.every(function(k){return S.inventory[k]===o[k];});})()`));

  shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, 'shot-items.png'), Buffer.from(shot.data, 'base64'));

  // 7. 药瓶页
  await evalJS(`document.querySelector('#ew-tr-tabs [data-tab="potions"]').click(); true`);
  await sleep(100);
  await sleep(650);
  const active0 = await evalJS(`document.getElementById('ew-tr-potion-count').textContent`);
  const real0 = await evalJS('String(traenkeAktiv().length)');
  check('药瓶页显示当前生效数量', active0 === real0, 'shown=' + active0 + ' real=' + real0);
  check('默认上限显示 3', await evalJS(`document.querySelector('.ew-tr-potion-head').textContent.indexOf('3') >= 0`));

  // 上限 99
  await evalJS(`(function(){var i=document.querySelector('[data-input="potion-cap"]'); i.value='99'; document.querySelector('[data-act="cap-apply"]').click(); return true;})()`);
  await sleep(100);
  check('药瓶上限设为 99（补丁成功）', await evalJS(`window.__ewTrankCap() === 99 && document.querySelector('.ew-tr-potion-head').textContent.indexOf('99') >= 0`), await evalJS(`document.getElementById('ew-tr-status').textContent`));

  // 给测试药水补库存（真实存档里只有 3 种药水有货）
  await evalJS(`S.inventory.berserker_brew = 5; S.inventory.ember_heart_elixir = 5; true`);
  // 用游戏自身的 useBoost 连续喝 4 瓶不同药水 → 全部成功
  const drink = await evalJS(`(function(){ var ids=['arcane_tonic','berserker_brew','ember_heart_elixir','lucky_charm']; return ids.map(function(id){ return useBoost(id) === true; }); })()`);
  check('上限 99 后连续饮用 4 种药水全部成功', Array.isArray(drink) && drink.every(Boolean), JSON.stringify(drink));
  await sleep(600);
  const active1 = await evalJS(`document.getElementById('ew-tr-potion-count').textContent`);
  const real1 = await evalJS('String(traenkeAktiv().length)');
  check('当前生效数量实时刷新（≥4 且与 traenkeAktiv 一致）', active1 === real1 && Number(active1) >= 4, 'shown=' + active1 + ' real=' + real1 + ' / ' + await evalJS('JSON.stringify(traenkeAktiv())'));
  shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, 'shot-potions.png'), Buffer.from(shot.data, 'base64'));

  // 恢复默认 3 → 第 5 种新药水被拦截
  await evalJS(`document.querySelector('[data-act="cap-reset"]').click(); true`);
  await sleep(100);
  check('恢复默认上限 3', await evalJS('window.__ewTrankCap() === 3'));
  // 只留 3 个生效，第 4 瓶应被原版逻辑拦截
  await evalJS(`(function(){ S.boosts = { lucky_charm: Date.now()+100000, swift_brew: Date.now()+100000, arcane_tonic: Date.now()+100000 }; return true; })()`);
  const blocked = await evalJS(`(function(){ window.__trankModal=0; var r = useBoost('berserker_brew'); return r === false && window.__trankModal === 1; })()`);
  check('上限 3 时第 4 瓶被原版逻辑拦截', blocked, await evalJS('JSON.stringify({r:window.__trankModal, act:traenkeAktiv()})'));

  // 背包药水全部生效
  await evalJS(`document.querySelector('[data-act="potion-activate-all"]').click(); true`);
  await sleep(120);
  const actAll = await evalJS(`traenkeAktiv()`);
  check('背包药水全部生效（5 种有货药水全部生效）', actAll.length === 5, `${actAll.length} 种: ${actAll.join(',')}`);
  check('非药水增益(aufbruch/ev_fluss)未被误删或误加', await evalJS(`!('ev_fluss' in S.boosts)`));

  // 清除药水效果：药水清空，非药水保留
  await evalJS(`S.boosts.aufbruch = Date.now() + 100000; true`);
  await evalJS(`document.querySelector('[data-act="potion-clear"]').click(); true`);
  await sleep(100);
  check('清除药水效果后仅剩非药水增益', await evalJS(`traenkeAktiv().length === 0 && !!S.boosts.aufbruch`), await evalJS('JSON.stringify(Object.keys(S.boosts))'));

  // 撤销清除
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await sleep(100);
  check('撤销清除药水', await evalJS(`traenkeAktiv().length === 5`), await evalJS('JSON.stringify(traenkeAktiv())'));

  // 7.5 等级页
  await evalJS(`document.querySelector('#ew-tr-tabs [data-tab="levels"]').click(); true`);
  await sleep(120);
  const skillRows = await evalJS(`document.querySelectorAll('#ew-tr-body [data-skill-row]').length`);
  const skillKeys = await evalJS(`Object.keys(S.skills).length`);
  check('等级页列出全部技能', skillRows === skillKeys && skillRows === 25, `rows=${skillRows} skills=${skillKeys}`);
  check('等级页分组显示(采集/制作/战斗与其他)', await evalJS(`document.querySelectorAll('#ew-tr-body [data-live-gsum]').length === 3`), await evalJS(`Array.prototype.map.call(document.querySelectorAll('#ew-tr-body .ew-tr-sec'), function(e){return e.textContent;}).join(' | ')`));
  check('等级页当前等级显示与游戏一致', await evalJS(`document.querySelector('[data-live-lv="mining"]').textContent === (skillLevel('mining') + '/' + skillCap('mining'))`), await evalJS(`document.querySelector('[data-live-lv="mining"]').textContent + ' vs ' + skillLevel('mining')`));
  const skillsSnapshot = await evalJS(`JSON.stringify(Object.keys(S.skills).reduce(function(o,k){o[k]=S.skills[k].xp;return o;},{}))`);

  // 单项设为 50 级
  await evalJS(`(function(){var r=document.querySelector('[data-skill-row="mining"]'); r.querySelector('input').value='50'; r.querySelector('[data-act="set-skill"]').click(); return true;})()`);
  await sleep(120);
  check('单项设置 采矿=50 级（写入 xpForLevel(50)）', await evalJS(`skillLevel('mining') === 50 && S.skills.mining.xp === xpForLevel(50)`), 'lv=' + await evalJS(`skillLevel('mining')`) + ' xp=' + await evalJS('S.skills.mining.xp'));
  check('等级行实时显示 50/100', await evalJS(`document.querySelector('[data-live-lv="mining"]').textContent === '50/100'`), await evalJS(`document.querySelector('[data-live-lv="mining"]').textContent`));

  // 全部设为 80 级
  await evalJS(`(function(){var i=document.querySelector('[data-input="bulk-levels"]'); i.value='80'; document.querySelector('[data-act="set-all-levels"]').click(); return true;})()`);
  await sleep(650);
  check('全部技能设为 80 级', await evalJS(`Object.keys(S.skills).every(function(id){ return skillLevel(id) === 80; })`), await evalJS(`Object.keys(S.skills).map(function(id){return id+':'+skillLevel(id);}).slice(0,6).join(',')`));
  check('分组总计实时刷新(采集 6×80=480)', await evalJS(`document.querySelector('[data-live-gsum="gather"]').textContent === '总计 480'`), await evalJS(`document.querySelector('[data-live-gsum="gather"]').textContent`));
  shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotDir, 'shot-levels.png'), Buffer.from(shot.data, 'base64'));

  // 撤销全部 80 → 回到快照（mining=50，其余原值）
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await sleep(120);
  check('撤销全部等级修改', await evalJS(`(function(){var o=JSON.parse(${JSON.stringify(skillsSnapshot)}); if(skillLevel('mining') !== 50) return false; return Object.keys(S.skills).every(function(k){ return k === 'mining' ? true : S.skills[k].xp === o[k]; });})()`), 'mining=' + await evalJS(`skillLevel('mining')`));

  // 全部满级
  await evalJS(`document.querySelector('[data-act="max-all-levels"]').click(); true`);
  await sleep(120);
  check('全部满级(100)', await evalJS(`Object.keys(S.skills).every(function(id){ return skillLevel(id) === 100; })`), await evalJS(`Object.keys(S.skills).map(function(id){return id+':'+skillLevel(id);}).slice(0,4).join(',')`));
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await sleep(120);
  check('撤销全部满级', await evalJS(`skillLevel('mining') === 50 && skillLevel('melee') < 100`), 'mining=' + await evalJS(`skillLevel('mining')`) + ' melee=' + await evalJS(`skillLevel('melee')`));

  // 单行「满级」按钮 + 超上限自动钳制
  await evalJS(`document.querySelector('[data-skill-row="fishing"] [data-act="max-skill"]').click(); true`);
  await sleep(100);
  check('单项满级按钮：钓鱼=100', await evalJS(`skillLevel('fishing') === 100`), 'lv=' + await evalJS(`skillLevel('fishing')`));
  await evalJS(`(function(){var r=document.querySelector('[data-skill-row="alchemy"]'); r.querySelector('input').value='999'; r.querySelector('[data-act="set-skill"]').click(); return true;})()`);
  await sleep(100);
  check('超过上限自动钳制为 100 级', await evalJS(`skillLevel('alchemy') === 100`), await evalJS(`document.getElementById('ew-tr-status').textContent`));
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await evalJS(`document.querySelector('#ew-tr-foot [data-act="undo"]').click(); true`);
  await sleep(120);
  check('撤销后回到快照状态(钓鱼/炼金恢复)', await evalJS(`(function(){var o=JSON.parse(${JSON.stringify(skillsSnapshot)}); return S.skills.fishing.xp === o.fishing && S.skills.alchemy.xp === o.alchemy;})()`));

  // 切回药瓶页（第 8 节会用到药瓶上限输入框）
  await evalJS(`document.querySelector('#ew-tr-tabs [data-tab="potions"]').click(); true`);
  await sleep(100);

  // 8. 键盘隔离 + Esc 关闭
  await evalJS(`(function(){ var seen=0; document.addEventListener('keydown', function(){ seen++; }); window.__seenKeys=0; document.addEventListener('keydown', function(e){ window.__seenKeys++; }); var i=document.querySelector('[data-input="potion-cap"]'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', {key:'a', bubbles:true})); return true; })()`);
  await sleep(50);
  check('面板内按键不冒泡到 document', await evalJS('window.__seenKeys === 0'), 'seen=' + await evalJS('window.__seenKeys'));
  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})); true`);
  await sleep(120);
  check('Esc 关闭面板', await evalJS('document.getElementById("ew-tr-panel").hidden === true'));
  check('关闭后 FAB 重新显示', await evalJS('document.getElementById("ew-tr-fab").style.display !== "none"'));

  // 9. 最终无错误
  const errs = await evalJS('window.__errors');
  check('全程无 JS 错误', errs.length === 0, JSON.stringify(errs));

  // 10. 药水上限持久化：localStorage
  check('药瓶上限写入 localStorage', await evalJS(`localStorage.getItem('ew_trainer_potion_cap') === '3'`), await evalJS(`String(localStorage.getItem('ew_trainer_potion_cap'))`));

  const failed = results.filter(r => !r.ok);
  console.log(`\n==== ${results.length - failed.length}/${results.length} passed ====`);
  if (failed.length) { console.log('FAILED:', failed.map(f => f.name).join(' | ')); process.exitCode = 1; }
} catch (e) {
  console.error('TEST ERROR:', e);
  process.exitCode = 1;
} finally {
  try { ws && ws.close(); } catch (e) {}
  try { edge.kill(); } catch (e) {}
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
}
