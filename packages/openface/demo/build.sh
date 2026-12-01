#!/bin/bash
# openface 标准布局 demo 构建（纯 demo 副作用：从源码现编，不动 openface dist，不碰 pnpm 硬链接）
# 用法：bash demo/build.sh   （改完 openface 源码后重跑 + 刷新页面即见）
set -e
echo "构建 openface demo ..." >&2
DIR=$(cd "$(dirname "$0")" && pwd)
PKG=$(dirname "$DIR")
mkdir -p "$DIR/dist/assets"

TW="$PKG/node_modules/.bin/tailwindcss"
ESBUILD="$PKG/node_modules/.bin/esbuild"

# 1) CSS：从 openface 源码现编（覆盖组件 + demo 用到的全部类）
"$TW" -i "$DIR/tailwind-input.css" -o "$DIR/dist/assets/openface.css" --minify
cp "$DIR/tokens.css" "$DIR/dist/assets/tokens.css"

# 2) JS：esbuild 打包 demo + openface 源码（直连源码 = 以后改进实时生效）
#    重渲染器（leaflet/libredwg 等）是懒加载动态 import → external 即可，不进包、运行时不碰不炸；
#    懒加载动态 import 的重包（docx-preview/jspdf/jszip/hls.js/xlsx/mermaid/three 等）同样
#    --external：它们只在文件查看器打开对应文件时才 import，demo 首屏不碰 → 包瘦身、加载完整；
#    .css/.png 等资源 empty 丢弃（demo 样式只用现编的 openface.css）。
"$ESBUILD" "$DIR/main.tsx" --bundle --format=esm --jsx=automatic \
  --outfile="$DIR/dist/demo.js" --minify \
  --define:process.env.NODE_ENV='"production"' \
  --loader:.png=dataurl --loader:.svg=dataurl \
  --loader:.css=empty --loader:.jpg=empty --loader:.gif=empty --loader:.wasm=empty \
  --external:node:* --external:leaflet --external:leaflet/* --external:@mlightcad/* \
  --external:docx-preview --external:jspdf --external:jszip --external:hls.js \
  --external:xlsx --external:sql.js --external:parquet-wasm --external:apache-arrow \
  --external:pptx-preview --external:mermaid --external:three --external:shapefile \
  --external:omnimail --external:@myriaddreamin/* --external:@plantuml/*

cp "$DIR/index.html" "$DIR/dist/index.html"
# 品牌 logo 静态端点（随包资产 → dist/assets，HTTP 200 可取；渲染用 data URI 内嵌）
cp "$PKG/assets/app-icon-512.png" "$DIR/dist/assets/app-icon-512.png"
echo "OK -> $DIR/dist （服务根：http://<host>:8099/）" >&2
