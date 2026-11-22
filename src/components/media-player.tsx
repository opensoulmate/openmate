'use client';
import { useEffect, useRef, useState } from 'react';
import { rememberMediaPosition, recallMediaPosition } from '@/lib/media-position';

/**
 * InlineMedia —— 聊天内联媒体播放器（P0#1）。
 * 源走 /api/media（HTTP Range 流式，可拖进度、大文件不整段进内存）；
 * 播放位置按 src 记忆，流式重挂/切会话回来不归零（media-position.ts）。
 */
interface InlineMediaProps {
  filePath: string;
  mimeType?: string;
  className?: string;
}

function mediaSrc(filePath: string): string {
  return `/api/media?path=${encodeURIComponent(filePath)}`;
}

export function InlineMedia({ filePath, mimeType, className }: InlineMediaProps) {
  const src = mediaSrc(filePath);
  const kind: 'video' | 'audio' | 'image' | 'other' = (mimeType || '').startsWith('video/')
    ? 'video'
    : (mimeType || '').startsWith('audio/')
      ? 'audio'
      : (mimeType || '').startsWith('image/')
        ? 'image'
        : 'other';
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);

  // 断点恢复：loadedmetadata 后 seek 回记忆位置（src 变化时重新挂逻辑）
  useEffect(() => {
    setFailed(false);
    const el = ref.current;
    if (!el) return;
    const remembered = recallMediaPosition(src);
    const onLoaded = () => {
      const r = recallMediaPosition(src);
      if (r && Number.isFinite(r.time) && r.time > 0) {
        el.currentTime = r.time;
        if (!r.paused) void (el as HTMLVideoElement).play?.().catch(() => {});
      }
    };
    el.addEventListener('loadedmetadata', onLoaded);
    if (remembered && el.readyState >= 1) onLoaded();
    return () => el.removeEventListener('loadedmetadata', onLoaded);
  }, [src]);

  // 持续记忆 + 卸载时落一笔
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const commit = () => rememberMediaPosition(src, el.currentTime, el.paused);
    el.addEventListener('timeupdate', commit);
    el.addEventListener('pause', commit);
    el.addEventListener('ended', commit);
    return () => {
      commit();
      el.removeEventListener('timeupdate', commit);
      el.removeEventListener('pause', commit);
      el.removeEventListener('ended', commit);
    };
  }, [src]);

  if (kind === 'image') {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={filePath.split('/').pop() || ''} className={className ?? 'w-full max-h-80 object-contain bg-black/20'} loading="lazy" onError={() => setFailed(true)} style={failed ? { display: 'none' } : undefined} />;
  }
  if (failed) {
    return <div className="px-3 py-2 text-xs text-muted-foreground">媒体加载失败：{filePath.split('/').pop()}</div>;
  }
  if (kind === 'video') {
    return (
      <video
        ref={ref as React.Ref<HTMLVideoElement>}
        controls
        preload="metadata"
        src={src}
        className={className ?? 'w-full max-h-[420px] bg-black'}
        onError={() => setFailed(true)}
      />
    );
  }
  if (kind === 'audio') {
    return (
      <audio
        ref={ref as React.Ref<HTMLAudioElement>}
        controls
        preload="metadata"
        src={src}
        className={className ?? 'w-full'}
        onError={() => setFailed(true)}
      />
    );
  }
  return null;
}
