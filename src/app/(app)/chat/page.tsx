"use client";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
// v3.6 拍板④：openface 换皮引擎——产品侧注入 Dracula 皮值（试点页先行，全站统一更改待用户过目后铺开）
import "@/lib/openface-skin";

const ChatClient = dynamic(() => import("./chat-client").then((m) => m.ChatClient), { ssr: false });

export default function ChatPage() {
  // ?new=timestamp forces re-mount when clicking SoulMate "+" button
  const searchParams = useSearchParams();
  const key = searchParams.get("new") || "default";
  return <ChatClient key={key} />;
}
