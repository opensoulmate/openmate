#!/usr/bin/env python3
"""x11-input-shape — 设置 X11 窗口的输入形状（XShapeInput）。

2026-12-26 桌宠「透明部分鼠标穿透」实测结论：Electron 的 setShape（@experimental）
在 Electron 45/Linux-X11 上会把窗口输入整体掐死（整窗矩形也 0 命中），
setIgnoreMouseEvents 的 forward 在 Linux 不转发 mousemove（悬停后无法翻回）。
两条官方路径都断 → 直接打 X11 Shape 扩展（系统库，非外部件）：窗口只在
给定矩形内收鼠标，其余区域穿透到背后窗口——像素级透明穿透的根机制。

用法：python3 x11-input-shape.py <windowId> 'reset' | 'x,y,w,h;x,y,w,h;…'
（矩形=窗口客户区坐标；reset=恢复默认整窗命中。）
"""
import ctypes
import sys

SHAPE_INPUT = 2  # ShapeInput
SHAPE_SET = 0    # ShapeSet
UNSORTED = 0     # Unsorted（YXSorted/YXBanded 会对手未排序矩形报 BadMatch，实测）


class XRectangle(ctypes.Structure):
    _fields_ = [
        ('x', ctypes.c_short),
        ('y', ctypes.c_short),
        ('width', ctypes.c_ushort),
        ('height', ctypes.c_ushort),
    ]


def main() -> int:
    if len(sys.argv) < 3:
        print('usage: x11-input-shape.py <windowId> reset|x,y,w,h[;...]', file=sys.stderr)
        return 2
    win = int(sys.argv[1], 0)
    spec = sys.argv[2]
    x11 = ctypes.CDLL('libX11.so.6')
    xext = ctypes.CDLL('libXext.so.6')
    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    # 参数必须显式声明（ctypes 缺省按 c_int 传=指针被截断→BadMatch，2026-12-26 实测）
    xext.XShapeCombineRectangles.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ctypes.POINTER(XRectangle), ctypes.c_int, ctypes.c_int, ctypes.c_int]
    xext.XShapeCombineMask.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ctypes.c_ulong, ctypes.c_int]
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    dpy = x11.XOpenDisplay(None)
    if not dpy:
        print('XOpenDisplay failed', file=sys.stderr)
        return 3
    d = ctypes.c_void_p(dpy)
    try:
        if spec == 'reset':
            xext.XShapeCombineMask(d, ctypes.c_ulong(win), SHAPE_INPUT, 0, 0, ctypes.c_ulong(0), SHAPE_SET)
        else:
            rects = []
            for part in spec.split(';'):
                if not part.strip():
                    continue
                x, y, w, h = (int(v) for v in part.split(','))
                rects.append(XRectangle(x, y, w, h))
            if not rects:
                xext.XShapeCombineMask(d, ctypes.c_ulong(win), SHAPE_INPUT, 0, 0, ctypes.c_ulong(0), SHAPE_SET)
            else:
                arr = (XRectangle * len(rects))(*rects)
                xext.XShapeCombineRectangles(
                    d, ctypes.c_ulong(win), SHAPE_INPUT, 0, 0, arr, len(rects), SHAPE_SET, UNSORTED)
        x11.XFlush(d)
    finally:
        x11.XCloseDisplay(d)
    return 0


if __name__ == '__main__':
    sys.exit(main())
