import { redirect } from "next/navigation";

// /ai-groups → /chat 对应视图（2026-11-21 对话/群组二页合一用户令）：
// 一级菜单只剩「对话」，群组=对话内群组切换列；本路由防死链重定向，query 原样带上
// （讨论直达 ?group=&topic= 流程经此继续工作），功能零删减。
export default async function AIGroupsRedirect({ searchParams }: { searchParams?: unknown }) {
  const sp = (await Promise.resolve(searchParams)) as Record<string, string | string[] | undefined> | undefined;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(sp || {})) {
    if (typeof v === "string") qs.set(k, v);
  }
  qs.set("view", "groups");
  redirect(`/chat?${qs.toString()}`);
}
