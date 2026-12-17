#!/bin/bash
# OpenMate Desktop 启动器：显式带上桌面会话显示口（Wayland/X11 双兼容）
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/1000}"
if [ -z "$WAYLAND_DISPLAY" ] && [ -S "$XDG_RUNTIME_DIR/wayland-0" ]; then
    export WAYLAND_DISPLAY=wayland-0
fi
export XDG_SESSION_TYPE="${XDG_SESSION_TYPE:-wayland}"
export ELECTRON_DISABLE_SANDBOX=1
# Wayland 黑屏保险：GPU 画不出时用软件渲染（可删)
export ELECTRON_EXTRA_LAUNCH_ARGS="${ELECTRON_EXTRA_LAUNCH_ARGS} --disable-gpu"
cd "$(dirname "$0")"
# 悬浮 HUD（借鉴清单第 4 件）需要窗口定位/贴边半隐藏/常驻置顶——GNOME Wayland 合成器
# 对 xdg_toplevel 完全无视客户端位置与置顶请求（实测：setBounds 位置是客户端自说自话，
# 窗口被 mutter 居中摆放、置顶无效）。XWayland 路径（X11 后端）有完整 EWMH：定位/贴边/
# _NET_WM_STATE_ABOVE 全部真生效（Hermes hud-windowing.ts 同款「X11=置顶逃生舱」结论）。
# 有 XWayland（DISPLAY 在）就走 X11 后端；纯 Wayland 无 XWayland 时如实回退 auto（HUD
# 窗口几何能力降级但主窗照常）。
OZONE_ARGS=""
if [ -n "$DISPLAY" ]; then
    OZONE_ARGS="--ozone-platform=x11"
fi
exec ./node_modules/electron/dist/electron . --disable-gpu $OZONE_ARGS "$@"
