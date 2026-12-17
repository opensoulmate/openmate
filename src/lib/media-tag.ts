// media-tag.ts — MEDIA 标签产出物（交付物）提取唯一真源
//
// 三方同源消费：聊天附件卡（markdown-content）、分类视图（message-views）、
// 制品库（app/(app)/artifacts）。修前病灶：两处各持一份正则已漂移（markdown
// 侧有 mmd|mermaid、视图侧没有；html 谁都没有）——粘连裁剪规则一改就要改两处。
// 契约镜像：opensoul `src/api/artifacts.py`（制品库沉淀扫描，Python 侧同规则同
// 扩展名集）——两处语言不同无法共享代码，改一处必同步改另一处。

/** 收口扩展名集（路径以已知扩展名终结，负向断言防再吞一个点/斜杠） */
export const MEDIA_EXTS: readonly string[] = [
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp',
  'mp3', 'mp4', 'wav', 'ogg',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv',
  'txt', 'md', 'json', 'html', 'htm',
  'zip', 'tar', 'gz', 'py', 'ts', 'js', 'sh', 'mmd', 'mermaid',
];

/** 正则片段（扩展名 alternation，供 MEDIA 路径正则拼装） */
export const MEDIA_EXT_PATTERN = MEDIA_EXTS
  .map((e) => (e === 'jpg' ? 'jpe?g' : e === 'mp4' || e === 'mp3' ? 'mp[34]' : e === 'html' ? 'html?' : e))
  .join('|');

/**
 * MEDIA: 路径正则（扩展名收口，2026-11-25 病灶：路径后粘连的旁白不得进文件名）。
 * 路径必须以已知扩展名+负向断言终结，粘连输入也只拿干净名。
 */
export function mediaPathRegex(): RegExp {
  return new RegExp(
    `MEDIA:((?:\\/|~\\/)[^\\s\\n]*?\\.(?:${MEDIA_EXT_PATTERN}))(?![\\w.\\/])`,
    'g',
  );
}

/** 从文本提取 MEDIA 路径（保序去重） */
export function extractMediaPaths(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (!text) return out;
  const re = mediaPathRegex();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const p = m[1];
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

export type MediaSegment = { type: 'text'; text: string } | { type: 'file'; filePath: string };

/** 文本切成「普通段 + 文件卡段」（聊天附件卡渲染用） */
export function extractMediaSegments(content: string): MediaSegment[] {
  const out: MediaSegment[] = [];
  const re = mediaPathRegex();
  const seen = new Set<string>();
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m.index > last) out.push({ type: 'text', text: content.slice(last, m.index) });
    const filePath = m[1];
    if (!seen.has(filePath)) {
      seen.add(filePath);
      out.push({ type: 'file', filePath });
    }
    last = m.index + m[0].length;
  }
  if (last < content.length) out.push({ type: 'text', text: content.slice(last) });
  return out;
}

/** 文件名 → MIME（附件卡/预览/下载三方同源） */
export function mediaMimeType(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    pdf: 'application/pdf',
    md: 'text/markdown',
    txt: 'text/plain',
    json: 'application/json',
    html: 'text/html',
    htm: 'text/html',
    csv: 'text/csv',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    mp4: 'video/mp4',
    mmd: 'text/plain',
    mermaid: 'text/plain',
  };
  return map[ext] || 'application/octet-stream';
}

/** 制品类型（制品库筛选口径；与分类视图语义同族，表格单列=用户口径「图表/文档/表格/图片」） */
export type ArtifactCategory = 'image' | 'video' | 'audio' | 'sheet' | 'doc' | 'other';

export function categorizeArtifact(name: string, mimeType?: string): ArtifactCategory {
  const lower = name.toLowerCase();
  if ((mimeType && mimeType.startsWith('image/')) || /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(lower)) return 'image';
  if ((mimeType && mimeType.startsWith('video/')) || /\.(mp4|avi|mov|wmv|flv|mkv|webm)$/i.test(lower)) return 'video';
  if ((mimeType && mimeType.startsWith('audio/')) || /\.(mp3|wav|ogg|flac|aac|m4a|wma)$/i.test(lower)) return 'audio';
  if (/\.(xls|xlsx|csv)$/i.test(lower) || /excel|spreadsheet/.test(mimeType || '')) return 'sheet';
  if (
    (mimeType && /pdf|msword|powerpoint|officedocument|opendocument|text\/plain|text\/markdown|text\/html|application\/json/.test(mimeType)) ||
    /\.(pdf|docx?|pptx?|md|txt|json|html?|mmd|mermaid)$/i.test(lower)
  ) return 'doc';
  return 'other';
}
