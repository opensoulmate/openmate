import { NextRequest, NextResponse } from "next/server";
import { BackupError, bundleFilePath } from "@/lib/agent-backup/core";
import { readFileSync, statSync } from "node:fs";

export const runtime = "nodejs";

// 下载：原始字节 + Content-Disposition（禁走 JSON 接口存成 .docx 的旧坑）
export async function GET(req: NextRequest) {
  try {
    const name = req.nextUrl.searchParams.get("name") || "";
    if (!name) return NextResponse.json({ detail: "缺少 name 参数" }, { status: 400 });
    const path = bundleFilePath(name);
    const buf = readFileSync(path);
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(name)}"`,
        "Content-Length": String(statSync(path).size),
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof BackupError) return NextResponse.json({ detail: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ detail: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}