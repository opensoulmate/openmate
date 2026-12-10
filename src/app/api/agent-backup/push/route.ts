import { NextRequest, NextResponse } from "next/server";
import { BackupError, pushBundle } from "@/lib/agent-backup/core";

export const runtime = "nodejs";

function err(e: unknown): NextResponse {
  if (e instanceof BackupError) return NextResponse.json({ detail: e.message, code: e.code }, { status: e.status });
  return NextResponse.json({ detail: e instanceof Error ? e.message : String(e) }, { status: 500 });
}

// 迁移·上传：复用既有 climbing.top scp 上传链（desktop/publish-update.sh 同款通道）
// scp 后回读线上 URL 核验（上传成功≠可拉取），失败显式报错。
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const name = String(body?.name || "");
    if (!name) throw new BackupError("缺少备份文件名（name）", 400, "missing_name");
    return NextResponse.json(await pushBundle(name));
  } catch (e) {
    return err(e);
  }
}