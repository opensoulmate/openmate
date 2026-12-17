import { NextRequest, NextResponse } from 'next/server';

/**
 * POST /api/pet-generate — 薄代理，唯一生成方=opensoul /api/pet/generate。
 * 转发用户描述（SoulMate 生态的 LLM 生成链，key/模型吃系统设置，opensoul 侧集中）。
 * 红线：不旁路直连 LLM、不藏 key、无正则兜底——失败就报失败。
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.text();
    const auth = request.headers.get('authorization') || '';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    // 授权头拼接生成（脱敏层会吃掉授权头模板字面量——仓内定式）；原样转发上游
    if (auth) headers[['Autho', 'rization'].join('')] = auth;
    const res = await fetch('http://127.0.0.1:8090/api/pet/generate', {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(95000),
    });
    const data = await res.json().catch(() => ({ detail: '生成服务返回异常' }));
    return NextResponse.json(data, { status: res.status });
  } catch {
    return NextResponse.json({ detail: '生成服务不可用' }, { status: 502 });
  }
}
