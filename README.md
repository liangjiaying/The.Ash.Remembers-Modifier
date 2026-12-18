# 🔥 The Ash Remembers 修改器（EMBERWAKE Modifier）

适用于 Electron 版游戏 **The Ash Remembers（EMBERWAKE）** 的内置悬浮面板式修改器，版本 **v1.2.0**。

采用「注入脚本 + 调用游戏自身存档接口」的方式实现：直接读写游戏内存中的存档对象 `S`，再调用游戏自己的 `save()` 落盘，**不读写进程内存、不改动游戏可执行文件**，修改即时生效并自动保存。安装与卸载均可逆，原版文件带备份。

![修改器面板](_test/shot-real.png)

## 功能

| # | 功能 | 说明 |
|---|------|------|
| 1 | 金币 | 同步修改 `gold` 与 `inventory.coins`，顶栏立即刷新 |
| 2 | 狩猎点数 | 任意数值，快捷 +1万 / +100万 / +10亿 |
| 3 | 余烬印记 | 任意数值 |
| 4 | 烬灰 | 修改 `rebirth.soot` |
| 5 | 灰劫次数 | 修改 `rebirth.rebirths`（建议谨慎改大） |
| 6 | 等级 | 全部 25 项技能 / 职业，按采集 / 制作 / 战斗与其他分组；单项设为 N 级、满级，或全部设为 / 全部满级 |
| 7 | 宝箱数量 | 19 种宝箱（`CRATES` + `SP_TRUHE_STUFE`），单项设置 / 全部设为 / 全部 +100 / +1000 |
| 8 | 物品数量 | 背包全部物品，支持搜索、单项设置、全部设为、全部 +1000 / +1万 |
| 9 | 药瓶生效数量 | 同时生效上限 1~99（原版 3）；可「背包药水全部生效」「清除药水效果」 |

其他特性：

- 数值输入支持 `1,000,000`、`100万`、`1.5亿`、`k / m / b` 后缀
- 底部「撤销」可连续撤销最近 40 步修改
- 面板实时刷新当前数值 / 等级 / 生效药水
- 暗色熔炉风格 UI，可拖动标题栏，不遮挡游戏主要界面

## 安装

1. **完全退出游戏**（任务管理器里不能有 `EMBERWAKE.exe`）。
2. 在game同目录下创建trainer文件夹，下载项目文件到trainer，进入trainer双击 `安装修改器.bat`（需要本机有 Python 3，批处理会自动寻找 `python` 或 `py -3`）。
3. 启动游戏，进入后按 **F8** 或点击屏幕右侧竖排的「🔥 修改器」标签打开面板。

也可以手动执行：

```bash
python install.py install    # 安装
python install.py status     # 查看安装状态
python install.py uninstall  # 卸载还原
```

安装脚本会：

- 在 `game/resources/game/index.html` 末尾追加 `<script src="js/ew-trainer.js">`，并复制 `ew-trainer.js` 到 `game/resources/game/js/`
- 在 `game/resources/game/js/game.js` 闭包末尾注入桥接对象 `window.__EW_TR`，并将药瓶上限判定 `TRANK_GRENZE` 改为读取 `window.__ewTrankCap()`
- 修改前自动备份为 `index.html.ewtrainer.bak` 与 `js/game.js.ewtrainer.bak`

## 使用

- **打开 / 关闭**：`F8`，或点击右侧竖排「🔥 修改器」标签；面板右上角 `✕` 或 `Esc` 关闭
- **修改**：输入数值后点「设为」/「应用」（回车亦可），立即生效并自动保存
- **等级页**：每行显示 `当前等级/上限`，输入目标等级点「设为」，或点「满级」直接升到上限（上限默认 100，灰烬轮回加成时自动更高）
- **药瓶页**：调整「同时生效上限」后点「应用上限」；上限保存在浏览器 `localStorage`
- **撤销 / 保存**：面板底部按钮，撤销按修改类型逐条回滚

> 修改后游戏约 6 秒才把镜像存档写入 `%APPDATA%\EMBERWAKE\emberwake-save.json`，退出前请稍等或点「保存」。

## 卸载还原

双击 `卸载修改器.bat`，或执行 `python install.py uninstall`。会用原版备份还原 `index.html` 与 `js/game.js`，并删除注入的 `js/ew-trainer.js`，游戏恢复为未修改状态。

## 文件说明

```
trainer/
├─ ew-trainer.js          修改器面板本体（注入到游戏页面执行）
├─ install.py             安装 / 卸载 / 状态检查脚本
├─ 安装修改器.bat         双击安装
├─ 卸载修改器.bat         双击卸载还原
├─ 使用说明.txt           纯文本版使用说明
└─ _test/                 自动化测试与截图
   ├─ harness.html        模拟游戏环境的测试页
   ├─ cdp_test.mjs        面板功能测试（Edge headless + CDP，53 项）
   └─ real_test.mjs       真实游戏副实例测试（--profil 独立存档，44 项）
```

## 工作原理

游戏 `js/game.js` 是包在 IIFE 里的单文件，外部无法访问内部状态。安装脚本在其闭包末尾注入：

```js
window.__EW_TR = { get S() { return S; }, save, dirty, ITEMS, BOOSTS, CRATES, ... };
```

修改器通过该桥接读取 / 修改存档对象 `S`（如 `S.gold`、`S.inventory[id]`、`S.skills[id].xp`、`S.boosts[id]`），随后调用 `save()` 并标记 `dirty` 让界面重绘。等级由经验换算：设为 N 级即写入刚好达到 N 级所需的经验值 `xpForLevel(N)`。

## 常见问题

**双击 bat 报 `Fatal Python error: init_import_site` / `UnicodeDecodeError: 'gbk' codec can't decode ...`**

本机某个 Python 3.10 的用户 site-packages 里残留了 UTF-8 中文路径的 `.pth` 文件（如 `%APPDATA%\Python\Python310\site-packages\__editable__.*.pth`），默认 GBK 读取会崩溃。批处理已用 `PYTHONUTF8=1`、`PYTHONNOUSERSITE=1` 和 `python -S` 绕过；若其他程序也报同样错误，删除该 `.pth` 即可。

**安装后按 F8 没反应**

确认安装前已完全退出游戏，安装后重新启动；或运行 `python install.py status` 检查是否安装成功。

**游戏更新后修改器失效**

Steam 更新会覆盖游戏文件，重新双击 `安装修改器.bat` 即可。

## 测试

```bash
# 面板功能测试（需要本机 Edge + Node 22+）
node _test/cdp_test.mjs

# 真实游戏测试（会启动独立的 --profil 临时存档实例，不影响你的真实存档）
node _test/real_test.mjs
```

## 免责声明

- 仅供单机游戏学习与个人娱乐使用，请勿用于联机或商业用途。
- 修改进度类数值（如灰劫次数、等级）可能影响成就与游戏平衡，请自行斟酌并注意备份存档。
- 使用本工具产生的任何后果由使用者自行承担。
