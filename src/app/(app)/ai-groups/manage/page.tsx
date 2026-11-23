"use client";
import dynamic from "next/dynamic";

// 群组管理整页（2026-11-23 用户令：按标准布局来=openface 三栏整页，禁弹层）。
// 内容=群公告+群聊成员（用户参考图布局），入口 router.push 整页路由（规范 28-UI-v1.0 §3.3）。
const GroupManageClient = dynamic(() => import("./manage-client").then((m) => m.GroupManageClient), { ssr: false });

export default function GroupManagePage() {
  return <GroupManageClient />;
}
