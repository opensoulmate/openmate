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

// 两段式第二段：只认 preview 签发的一次性 confirm_token（used→409 / 过期→410 / 票→404）
// 恢复前自动快照（撤销凭据），恢复链幂等（overwrite=删作用域再插 / skip=INSERT OR IGNORE）。
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const token = String(body?.confirm_token || "");
    const policy: "skip" | "overwrite" = body?.conflict_policy === "skip" ? "skip" : "overwrite";
    const entry = consumeToken(token, "import");
    const bundle = parseBundle(readFileSync(entry.bundle_path));
    const result = restoreBundle(bundle, policy);
    return NextResponse.json({
      ok: true,
      backup_id: bundle.manifest.backup_id,
      scope: bundle.manifest.scope,
      counts: bundle.manifest.counts,
      result,
    });
  } catch (e) {
    return err(e);
  }
}