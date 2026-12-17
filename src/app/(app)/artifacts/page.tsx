"use client";
import dynamic from "next/dynamic";

const ArtifactsClient = dynamic(() => import("./artifacts-client").then((m) => m.ArtifactsClient), { ssr: false });

export default function ArtifactsPage() {
  return <ArtifactsClient />;
}
