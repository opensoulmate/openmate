import { NextRequest } from "next/server"
import { createReadStream } from "fs"
import { stat } from "fs/promises"
import { resolve } from "path"

export const runtime = "nodejs"

/**
 * /api/media —— 可拖进度的流式媒体源（P0#1，抄 Hermes media-range.ts 机制）。
 * 支持 HTTP Range（206/416，RFC 7233）：<video>/<audio> 的 seek 依赖 Range 请求，
 * 整文件 data URL / base64 JSON 不可 seek 且大文件整段进内存。
 */

const MIME: Record<string, string> = {
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon',
}

function isAllowedPath(p: string): boolean {
  const resolved = resolve(p)
  const home = process.env.HOME || "/home"
  return resolved.startsWith(home) || resolved.startsWith("/tmp") || resolved.startsWith("/var")
}

type Range = { start: number; end: number }

/** bytes=a-b / bytes=a- / bytes=-n；多 range 整体回 200；非法或不满足回 'invalid' */
function parseRange(header: string | null, size: number): Range | null | 'invalid' {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return header.includes(',') ? null : 'invalid' // 多 range 降级全量（RFC 7233 允许）
  const [, a, b] = m
  if (a === '' && b === '') return 'invalid'
  let start: number, end: number
  if (a === '') {
    // suffix: bytes=-n 最后 n 字节
    const n = parseInt(b, 10)
    if (n === 0) return 'invalid'
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = parseInt(a, 10)
    end = b === '' ? size - 1 : Math.min(parseInt(b, 10), size - 1)
  }
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= size) return 'invalid'
  return { start, end }
}

function headersFor(resolved: string, size: number): Record<string, string> {
  const ext = resolved.split('.').pop()?.toLowerCase() || ''
  return {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=0, must-revalidate',
    'Content-Disposition': 'inline',
  }
}

function streamFile(resolved: string, start: number, end: number): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      const s = createReadStream(resolved, { start, end })
      s.on('data', (c) => controller.enqueue(new Uint8Array(c as Buffer)))
      s.on('end', () => controller.close())
      s.on('error', (e) => controller.error(e))
    },
    cancel() {},
  })
}

async function handle(req: NextRequest, withBody: boolean): Promise<Response> {
  const path = req.nextUrl.searchParams.get("path")
  if (!path) return new Response(JSON.stringify({ error: "path parameter required" }), { status: 400, headers: { 'Content-Type': 'application/json' } })
  const resolved = resolve(path)
  if (!isAllowedPath(resolved)) return new Response(JSON.stringify({ error: "Path not allowed" }), { status: 403, headers: { 'Content-Type': 'application/json' } })

  let size: number
  try {
    const s = await stat(resolved)
    if (!s.isFile()) return new Response(JSON.stringify({ error: "Not a file" }), { status: 400, headers: { 'Content-Type': 'application/json' } })
    size = s.size
  } catch {
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  }

  const base = headersFor(resolved, size)
  const range = parseRange(req.headers.get('range'), size)
  if (range === 'invalid') {
    return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } })
  }
  if (range === null) {
    return new Response(withBody ? streamFile(resolved, 0, size - 1) : null, {
      status: 200, headers: { ...base, 'Content-Length': String(size) },
    })
  }
  return new Response(withBody ? streamFile(resolved, range.start, range.end) : null, {
    status: 206,
    headers: {
      ...base,
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Content-Length': String(range.end - range.start + 1),
    },
  })
}

export async function GET(req: NextRequest) { return handle(req, true) }
export async function HEAD(req: NextRequest) { return handle(req, false) }
