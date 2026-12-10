import { NextRequest, NextResponse } from "next/server";
import {
  BackupError, parseBundle, previewConflicts, issueToken, fetchBundleFromUrl,
} from "@/lib/agent-backup/core";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";

export const runtime = "nodejs";

function err(e: unknown): NextResponse {
  if (e instanceof BackupError) return NextResponse.json({ detail: e.message, code: e.code }, { status: e.status });
  return NextResponse.json({ detail: e instanceof Error ? e.message : String(e) }, { status: 500 });
}

// 两段式第一段：上传/拉取 → 验固化 → 同名冲突预检 → 发一次性 confirm_token
// 坏文件在这里显式报错（422），禁静默吞。
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    let raw: string;
    let name: string;
    let tempPath = "";
    if (body?.url) {
      const pulled = await fetchBundleFromUrl(String(body.url));
      raw = JSON.stringify(pulled.bundle);
      name = pulled.name;
      tempPath = pulled.temp_path;
      // 化校验已在 fetchBundleFromUrl 内完成，这里走统一冲突预检
      const { conflicts, session_ids } = previewConflicts(pulled.bundle);
      return NextResponse.json({
        manifest: pulled.bundle.manifest, conflicts, session_ids,
        confirm_token: issueToken("import", tempPath), name,
      });
    }
    if (typeof body?.content !== "string" || body.content.length === 0) {
      throw new BackupError("缺少备份文件内容（content）或 URL", 400, "missing_payload");
    }
    raw = body.content;
    name = String(body.name || "upload.json");
    const bundle = parseBundle(raw);
    // 固化快照落盘，execute 只认 token 对应的这份
    const dir = join(homedir(), ".openmate", "agent-backups", "tmp");
    mkdirSync(dir, { recursive: true });
    tempPath = join(dir, `import_${Date.now()}_${randomBytes(4).toString("hex")}.json`);
    writeFileSync(tempPath, raw);
    const { conflicts, session_ids } = previewConflicts(bundle);
    return NextResponse.json({
      manifest: bundle.manifest, conflicts, session_ids,
      confirm_token: issueToken("import", tempPath), name,
    });
  } catch (e) {
    return err(e);
  }
}