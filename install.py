# -*- coding: utf-8 -*-
"""
EMBERWAKE — The Ash Remembers · 修改器安装 / 卸载脚本

用法：
    python install.py install     安装修改器（注入 index.html 与 game.js 桥接，重启游戏后生效）
    python install.py uninstall   卸载修改器（恢复原版 index.html / game.js，删除注入脚本）
    python install.py status      查看当前安装状态

安装做的事（全部可逆，卸载时自动还原）：
    1. 把 trainer/ew-trainer.js 复制到 game/resources/game/js/ew-trainer.js
    2. 在 game/resources/game/index.html 的 </body> 前加一行 <script> 引用
    3. 在 game/resources/game/js/game.js 的闭包末尾注入桥接对象 window.__EW_TR
       （游戏本体是封闭的 IIFE，S / ITEMS / useBoost 等都不是全局变量，必须由桥接暴露）
    4. 把 game.js 里写死的药瓶同时生效上限 TRANK_GRENZE 判定改为读取 window.__ewTrankCap()
       （修改器可实时调节“药瓶生效数量”上限；找不到对应代码时自动跳过并在状态中标注）

原版文件备份为：
    game/resources/game/index.html.ewtrainer.bak
    game/resources/game/js/game.js.ewtrainer.bak
"""
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
GAME = os.path.join(ROOT, "game", "resources", "game")
INDEX = os.path.join(GAME, "index.html")
INDEX_BAK = os.path.join(GAME, "index.html.ewtrainer.bak")
GAME_JS = os.path.join(GAME, "js", "game.js")
GAME_JS_BAK = os.path.join(GAME, "js", "game.js.ewtrainer.bak")
SRC = os.path.join(HERE, "ew-trainer.js")
DST = os.path.join(GAME, "js", "ew-trainer.js")

INDEX_TAG = b'  <script src="js/ew-trainer.js?v=1"></script>\r\n'
INDEX_MARK = b"ew-trainer.js"
BRIDGE_MARK = b"__EW_TR"
BRIDGE_VER_MARK = b"skillLevel: skillLevel"
CAP_MARK = b"__ewTrankCap"

# game.js 里需要替换的两处 TRANK_GRENZE 用法（1 处判定 + 1 处显示）
CAP_OLD_1 = b"if (laufen.length >= TRANK_GRENZE) { if (!auto) trankErsetzenModal(id); return false; }"
CAP_NEW_1 = (b'if (laufen.length >= ((typeof window !== "undefined" && window.__ewTrankCap) ? '
             b'window.__ewTrankCap() : TRANK_GRENZE)) { if (!auto) trankErsetzenModal(id); return false; }')
CAP_OLD_2 = b'laufen.length + " / " + TRANK_GRENZE + "</div>"'
CAP_NEW_2 = (b'laufen.length + " / " + ((typeof window !== "undefined" && window.__ewTrankCap) ? '
             b'window.__ewTrankCap() : TRANK_GRENZE) + "</div>"')

BRIDGE_TPL = (
    "\r\n/* EW-TRAINER-BRIDGE: added by trainer/install.py (removed by uninstall) */\r\n"
    "try {\r\n"
    "  window.__EW_TR = {\r\n"
    "    get S() { return S; },\r\n"
    "    save: save, dirty: dirty, ITEMS: ITEMS, BOOSTS: BOOSTS, CRATES: CRATES, SP_TRUHE_STUFE: SP_TRUHE_STUFE,\r\n"
    "    L: L, tr: tr, fmt: fmt, toast: toast, updateBoostBar: updateBoostBar,\r\n"
    "    useBoost: useBoost, traenkeAktiv: traenkeAktiv, trankZaehltMit: trankZaehltMit,\r\n"
    "    bestandGesamt: bestandGesamt, trankDauerMs: trankDauerMs,\r\n"
    "    SKILLS: SKILLS, CFG: CFG, skillLevel: skillLevel, skillCap: skillCap,\r\n"
    "    xpForLevel: xpForLevel, levelForXp: levelForXp,\r\n"
    "    capPatched: __CAP_PATCHED__\r\n"
    "  };\r\n"
    "} catch (e) {}\r\n"
)


def out(msg):
    try:
        print(msg)
    except UnicodeEncodeError:
        print(msg.encode("utf-8", "replace").decode("ascii", "replace"))


def check_paths():
    if not os.path.isfile(SRC):
        out("[错误] 找不到 %s" % SRC)
        sys.exit(2)
    if not os.path.isfile(INDEX) or not os.path.isfile(GAME_JS):
        out("[错误] 找不到游戏目录：%s" % GAME)
        out("       请确认本脚本位于 <游戏根目录>/trainer/ 下。")
        sys.exit(2)


def index_injected():
    try:
        with open(INDEX, "rb") as f:
            return INDEX_MARK in f.read()
    except OSError:
        return False


def gamejs_patched():
    try:
        with open(GAME_JS, "rb") as f:
            return BRIDGE_MARK in f.read()
    except OSError:
        return False


def cap_patched():
    try:
        with open(GAME_JS, "rb") as f:
            return CAP_MARK in f.read()
    except OSError:
        return False


def install():
    check_paths()
    # 1) 复制注入脚本
    shutil.copyfile(SRC, DST)

    # 2) 注入 index.html（已注入则跳过）
    with open(INDEX, "rb") as f:
        html = f.read()
    if INDEX_MARK in html:
        out("[已安装] index.html 已注入，跳过")
    else:
        if not os.path.isfile(INDEX_BAK):
            shutil.copyfile(INDEX, INDEX_BAK)
            out("[备份] 原版 index.html 已备份为 index.html.ewtrainer.bak")
        pos = html.rfind(b"</body>")
        if pos < 0:
            out("[错误] index.html 中找不到 </body>，无法注入。")
            sys.exit(3)
        html = html[:pos] + INDEX_TAG + html[pos:]
        with open(INDEX, "wb") as f:
            f.write(html)
        out("[注入] 已把修改器脚本加入 index.html")

    # 3) 给 game.js 打桥接与药瓶上限补丁
    with open(GAME_JS, "rb") as f:
        gj = f.read()
    # 旧版桥接自动升级：从原版备份恢复后重新注入
    if BRIDGE_MARK in gj and BRIDGE_VER_MARK not in gj and os.path.isfile(GAME_JS_BAK):
        shutil.copyfile(GAME_JS_BAK, GAME_JS)
        with open(GAME_JS, "rb") as f:
            gj = f.read()
        out("[升级] 检测到旧版桥接，已从备份恢复原版 game.js 后重新注入")
    if BRIDGE_MARK in gj:
        out("[已安装] game.js 已包含修改器桥接，跳过（药瓶上限补丁：%s）" % ("已打" if CAP_MARK in gj else "未打"))
    else:
        if not os.path.isfile(GAME_JS_BAK):
            shutil.copyfile(GAME_JS, GAME_JS_BAK)
            out("[备份] 原版 game.js 已备份为 js/game.js.ewtrainer.bak")

        cap_ok = True
        if gj.count(CAP_OLD_1) == 1 and gj.count(CAP_OLD_2) == 1:
            gj = gj.replace(CAP_OLD_1, CAP_NEW_1).replace(CAP_OLD_2, CAP_NEW_2)
            out("[补丁] 药瓶同时生效上限已改为可调（读取 window.__ewTrankCap()）")
        else:
            cap_ok = False
            out("[警告] game.js 中未找到预期的药瓶上限判定代码，已跳过上限补丁（其余功能不受影响）")

        # 在闭包末尾（最后一个 })(); 之前）注入桥接
        anchor = b"\r\n})();"
        pos = gj.rfind(anchor)
        if pos < 0 or len(gj) - pos > 64:
            anchor = b"\n})();"
            pos = gj.rfind(anchor)
        if pos < 0 or len(gj) - pos > 64:
            out("[错误] game.js 末尾结构不符合预期，无法注入桥接。已恢复原版。")
            shutil.copyfile(GAME_JS_BAK, GAME_JS)
            sys.exit(4)
        bridge = BRIDGE_TPL.replace("__CAP_PATCHED__", "true" if cap_ok else "false").encode("utf-8")
        gj = gj[:pos] + bridge + gj[pos:]
        with open(GAME_JS, "wb") as f:
            f.write(gj)
        out("[注入] 已在 game.js 闭包末尾注入桥接对象 window.__EW_TR")

    out("")
    out("安装完成！")
    out("  · 请完全关闭游戏后重新启动（正在运行的游戏不会加载新脚本）")
    out("  · 进入游戏后按 F8，或点击屏幕右侧的「🔥 修改器」标签打开面板")
    out("  · 卸载请运行：python install.py uninstall")


def uninstall():
    check_paths()
    # 1) 恢复 index.html
    if os.path.isfile(INDEX_BAK):
        shutil.copyfile(INDEX_BAK, INDEX)
        os.remove(INDEX_BAK)
        out("[恢复] index.html 已恢复为安装前的原版")
    else:
        with open(INDEX, "rb") as f:
            html = f.read()
        lines = html.splitlines(keepends=True)
        kept = [ln for ln in lines if INDEX_MARK not in ln]
        if len(kept) != len(lines):
            with open(INDEX, "wb") as f:
                f.write(b"".join(kept))
            out("[清理] 已从 index.html 移除修改器引用")
        else:
            out("[提示] index.html 中没有修改器引用，无需清理")

    # 2) 恢复 game.js
    if os.path.isfile(GAME_JS_BAK):
        shutil.copyfile(GAME_JS_BAK, GAME_JS)
        os.remove(GAME_JS_BAK)
        out("[恢复] game.js 已恢复为安装前的原版")
    else:
        with open(GAME_JS, "rb") as f:
            gj = f.read()
        if BRIDGE_MARK in gj:
            # 无备份时按标记剥离桥接块
            start = gj.find(b"\r\n/* EW-TRAINER-BRIDGE")
            end = gj.find(b"} catch (e) {}\r\n", start)
            if start >= 0 and end >= 0:
                gj = gj[:start] + gj[end + len(b"} catch (e) {}\r\n"):]
            gj = gj.replace(CAP_NEW_1, CAP_OLD_1).replace(CAP_NEW_2, CAP_OLD_2)
            with open(GAME_JS, "wb") as f:
                f.write(gj)
            out("[清理] 已从 game.js 移除修改器桥接与补丁")
        else:
            out("[提示] game.js 中没有修改器桥接，无需清理")

    # 3) 删除注入脚本
    if os.path.isfile(DST):
        os.remove(DST)
        out("[删除] 已删除 %s" % DST)

    out("")
    out("卸载完成！重新启动游戏即为原版。")


def status():
    check_paths()
    out("游戏目录：%s" % GAME)
    out("index.html 已注入：%s" % ("是" if index_injected() else "否"))
    out("game.js 桥接已注入：%s" % ("是" if gamejs_patched() else "否"))
    try:
        with open(GAME_JS, "rb") as f:
            gj_now = f.read()
        out("等级桥接接口：%s" % ("有" if BRIDGE_VER_MARK in gj_now else "无（旧版桥接，请重新运行 install）"))
    except OSError:
        pass
    out("药瓶上限补丁：%s" % ("已打" if cap_patched() else "未打"))
    out("注入脚本存在：%s" % ("是" if os.path.isfile(DST) else "否"))
    out("原版备份：index=%s game.js=%s" % (
        "有" if os.path.isfile(INDEX_BAK) else "无",
        "有" if os.path.isfile(GAME_JS_BAK) else "无"))


if __name__ == "__main__":
    cmd = (sys.argv[1] if len(sys.argv) > 1 else "install").lower()
    if cmd == "install":
        install()
    elif cmd == "uninstall":
        uninstall()
    elif cmd == "status":
        status()
    else:
        out("用法：python install.py [install|uninstall|status]")
        sys.exit(1)
