import { NextRequest, NextResponse } from "next/server";
import {
  BackupError, consumeToken, parseBundle, restoreBundle,
} from "@/lib/agent-backup/core";
import { readFileSync } from "node:fs";

export const runtime = "nodejs";

function err(e: unknown): NextResponse {
  if (e instanceof BackupError) return NextResponse.json({ detail: e.message, code: e.code }, { status: e.status });
  return NextResponse.json({ detail: e instanceof Error ? e.message : String(e) }, { status: 500 });
}

// 一键回滚：快照=full-table 语义整表复原（幂等）；回滚前同样自动快照（可再撤销）。
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const entry = consumeToken(String(body?.confirm_token || ""), "rollback");
    const bundle = parseBundle(readFileSync(entry.bundle_path));
    const result = restoreBundle(bundle, "overwrite");
    return NextResponse.json({ ok: true, backup_id: bundle.manifest.backup_id, undo_of: bundle.manifest.undo_of, result });
  } catch (e) {
    return err(e);
  }
}