import { StudioFrameClient } from './studio-frame-client';

export default async function StudioFramePage({ params }: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <StudioFrameClient pluginId={decodeURIComponent(id)} />;
}
