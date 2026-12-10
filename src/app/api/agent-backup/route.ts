import { NextRequest, NextResponse } from "next/server";
import {
  BackupError, exportBundle, listBundleFiles, listSnapshotFiles, listAgents, listSessions,
} from "@/lib/agent-backup/core";

export const runtime = "nodejs";

function err(e: unknown): NextResponse {
  if (e instanceof BackupError) return NextResponse.json({ detail: e.message, code: e.code }, { status: e.status });
  return NextResponse.json({ detail: e instanceof Error ? e.message : String(e) }, { status: 500 });
}

// 清单：备份文件 + 快照（撤销凭据） + 选范围（智能体/会话，真实库读取）
export async function GET() {
  try {
    return NextResponse.json({
      bundles: listBundleFiles(),
      snapshots: listSnapshotFiles(),
      agents: listAgents(),
    });
  } catch (e) {
    return err(e);
  }
}

// 导出：scope → 单文件 .json（manifest+payload）
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const scopeType = body?.scope_type === "session" ? "session" : "agent";
    const scope = scopeType === "session"
      ? { type: "session" as const, session_id: String(body?.session_id || "") }
      : { type: "agent" as const, agent_id: String(body?.agent_id || "") };
    const { bundle, file } = exportBundle(scope);
    return NextResponse.json({ manifest: bundle.manifest, file: { name: file.name, size: file.size } });
  } catch (e) {
    return err(e);
  }
}

// 会话清单（选导出范围用）
export async function PUT(req: NextRequest) {
  try {
    const agentId = req.nextUrl.searchParams.get("agent_id") || undefined;
    return NextResponse.json({ sessions: listSessions(agentId) });
  } catch (e) {
    return err(e);
  }
}