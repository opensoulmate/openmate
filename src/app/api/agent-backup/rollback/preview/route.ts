import { NextRequest, NextResponse } from "next/server";
import {
  BackupError, issueToken, listSnapshotFiles,
} from "@/lib/agent-backup/core";

export const runtime = "nodejs";

function err(e: unknown): NextResponse {
  if (e instanceof BackupError) return NextResponse.json({ detail: e.message, code: e.code }, { status: e.status });
  return NextResponse.json({ detail: e instanceof Error ? e.message : String(e) }, { status: 500 });
}

// 撤销预检：恢复前自动快照的凭据包 → 发一次性 confirm_token
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const snapshotId = String(body?.snapshot_id || "");
    const snap = listSnapshotFiles().find((s) => s.manifest.backup_id === snapshotId);
    if (!snap) throw new BackupError(`快照不存在: ${snapshotId}`, 404, "snapshot_not_found");
    return NextResponse.json({
      manifest: snap.manifest,
      confirm_token: issueToken("rollback", snap.path),
    });
  } catch (e) {
    return err(e);
  }
}