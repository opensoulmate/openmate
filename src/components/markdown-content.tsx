'use client';
import { copyToClipboard } from "@/lib/clipboard";
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { Copy, Check, Pencil, Eye, EyeOff, FileText, Download } from 'lucide-react';
import { useState, useCallback, lazy, Suspense, useMemo, memo, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeSecretMask } from "@/lib/rehype-secret-mask";
import { remarkAutolinkFix } from "@/lib/remark-autolink-fix";
import { SecretAwareSpan } from '@/components/secret-pill';
import { scanForSecrets, maskCodeInText } from '@/lib/secret-redaction';
import { MermaidDiagram } from './mermaid-diagram';
import { InlineMedia } from './media-player';
import { useTranslation } from 'react-i18next';
import { previewDeliverable, downloadDeliverable } from '@/components/message-views';
import { mediaMimeType, extractMediaSegments } from '@/lib/media-tag';
import { escapeSingleTildes } from '@/lib/escape-single-tilde';

// Lazy load Monaco editor to avoid SSR issues
const MonacoEditor = lazy(() => import('@monaco-editor/react'));

// Memoized CodeBlock component to prevent unnecessary re-renders
const CodeBlock = memo(function CodeBlock({ 
  code, 
  language, 
  onApply 
}: CodeBlockProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editedCode, setEditedCode] = useState(code);
  // ── P1 流式输出脱敏展示：围栏代码块遮蔽（散文/行走 rehypeSecretMask）──
  const [showSecrets, setShowSecrets] = useState(false);
  const hasSecrets = useMemo(() => scanForSecrets(code, 'high').length > 0, [code]);
  const displayCode = useMemo(
    () => (hasSecrets && !showSecrets ? maskCodeInText(code, 'high') : code),
    [code, hasSecrets, showSecrets]
  );
  const isMountedRef = useRef(true);

  useEffect(() => {
    setEditedCode(code);
  }, [code]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const handleCopy = useCallback(() => {
    if (!isMountedRef.current) return;
    
    // WYSIWYG：未揭示时复制遮蔽文本（剪贴板不落真密钥），揭示后复制原文
    copyToClipboard(isEditing ? editedCode : displayCode);
    setCopied(true);
    
    const timer = setTimeout(() => {
      if (isMountedRef.current) {
        setCopied(false);
      }
    }, 2000);
    
    return () => clearTimeout(timer);
  }, [code, editedCode, isEditing, displayCode]);

  const handleApply = useCallback(() => {
    if (!isMountedRef.current) return;
    
    onApply?.(editedCode);
    setIsEditing(false);
  }, [editedCode, onApply]);

  const handleCancel = useCallback(() => {
    if (!isMountedRef.current) return;
    
    setEditedCode(code);
    setIsEditing(false);
  }, [code]);

  // Memoize syntax highlighter styles
  const syntaxHighlighterStyle = useMemo((): React.CSSProperties => ({
    margin: 0,
    borderRadius: 0,
    // 长代码行=折行全显（2026-12-04 返工：pre 横滚观感=右缘硬切更差，折返才完整）
    maxWidth: '100%',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }), []);

  return (
    <div className="relative group my-2 rounded-lg overflow-hidden border border-border/50">
      {/* Header bar */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-[var(--color-secondary)] text-xs text-muted-foreground">
        {/* 语言标签：可截断（窄屏禁一字一行塌陷=布局错位根修 2026-12-04） */}
        <span className="min-w-0 truncate whitespace-nowrap">{language || 'text'}</span>
        <div className="flex flex-wrap items-center gap-1 min-w-0">
          {hasSecrets && (
            <button
              onClick={() => setShowSecrets(v => !v)}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity hover:text-foreground px-1.5 py-0.5 rounded hover:bg-white/5"
              title={showSecrets
                ? t('markdown.maskSecretsTip', { defaultValue: '重新遮蔽敏感数据' })
                : t('markdown.revealSecretsTip', { defaultValue: '显示敏感数据（默认已遮蔽）' })}
            >
              {showSecrets ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
              <span>
                {showSecrets
                  ? t('markdown.maskSecrets', { defaultValue: '脱敏' })
                  : t('markdown.revealSecrets', { defaultValue: '显示' })}
              </span>
            </button>
          )}
          {!isEditing && (
            <button
              onClick={() => { setShowSecrets(true); setIsEditing(true); }}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity hover:text-foreground px-1.5 py-0.5 rounded hover:bg-white/5"
            >
              <Pencil className="w-3 h-3" />
              <span>{t('markdown.edit')}</span>
            </button>
          )}
          <button
            onClick={handleCopy}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity hover:text-foreground px-1.5 py-0.5 rounded hover:bg-white/5"
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copied ? t('markdown.copied') : t('markdown.copy')}
          </button>
        </div>
      </div>

      {/* Editor or SyntaxHighlighter */}
      {isEditing ? (
        <div className="border-t border-border/50">
          <Suspense fallback={<div className="p-4 text-muted-foreground">加载编辑器...</div>}>
            <MonacoEditor
              height="300px"
              defaultLanguage={language || 'text'}
              value={editedCode}
              onChange={(value) => setEditedCode(value || '')}
              theme="vs-dark"
              options={{
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                fontSize: 14,
                wordWrap: 'on',
                automaticLayout: true,
                scrollbar: {
                  vertical: 'auto',
                  horizontal: 'auto',
                  verticalScrollbarSize: 6,
                  horizontalScrollbarSize: 6,
                },
              }}
            />
          </Suspense>
          <div className="flex justify-end gap-2 px-3 py-2 bg-[var(--color-secondary)] border-t border-border/50">
            <button
              onClick={handleCancel}
              className="px-3 py-1 text-sm bg-background rounded border border-border hover:bg-secondary"
            >
              {t('markdown.cancel')}
            </button>
            <button
              onClick={handleApply}
              className="px-3 py-1 text-sm bg-primary text-primary-foreground rounded hover:bg-primary/90"
            >
              {t('markdown.apply')}
            </button>
          </div>
        </div>
      ) : (
        <SyntaxHighlighter
          language={language || 'text'}
          style={oneDark}
          customStyle={syntaxHighlighterStyle}
          wrapLongLines
          codeTagProps={{ style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }}
        >
          {displayCode}
        </SyntaxHighlighter>
      )}
    </div>
  );
});

interface CodeBlockProps {
  code: string;
  language: string;
  onApply?: (code: string) => void;
}

// Memoized Mermaid component
const MemoizedMermaid = memo(({ code }: { code: string }) => (
  <MermaidDiagram code={code} />
));

// ── MEDIA 标签文件卡片（消息视图；3e 统一布局：顶部路径栏/中部文件信息/底部按钮栏）──
// 历史：renderMediaTags 曾于 e3ffdd19 落地、后被 evo（fb1a5be4 [evo:a]）删除——
// 用户实际报障"发给我呀"（2026-10-12 周期#152）即此回归，恢复后勿再删。
// 提取/MIME 归一 src/lib/media-tag.ts 唯一真源（与 message-views/制品库三方同源）。
function MediaFileCard({ filePath }: { filePath: string }) {
  const fileName = filePath.split('/').pop() || filePath;
  const mimeType = mediaMimeType(fileName);
  const downloadUrl = `http://${window.location.hostname}:8092/api/file?path=${encodeURIComponent(filePath)}`;
  const inlineable = /^(image|video|audio)\//.test(mimeType);

  return (
    <div className="my-2 rounded-xl border border-border/60 bg-background/80 overflow-hidden">
      {/* 顶部：路径栏（灰条，3e 统一布局） */}
      <div className="px-3 py-1.5 border-b border-border/30 bg-muted/20">
        <span className="text-[10px] text-muted-foreground/60 truncate block">{filePath}</span>
      </div>
      {/* 内联播放器（P0#1）：/api/media Range 流式，可拖进度+断点记忆 */}
      {inlineable && (
        <div className="border-b border-border/30">
          <InlineMedia filePath={filePath} mimeType={mimeType} />
        </div>
      )}
      {/* 中部：文件信息 */}
      <div className="px-3 py-2.5 flex items-center gap-2">
        <FileText className="w-5 h-5 text-muted-foreground shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">{fileName}</p>
          <p className="text-[10px] text-muted-foreground/60">{mimeType}</p>
        </div>
      </div>
      {/* 底部：功能按钮栏（预览/下载/复制，3e 统一布局） */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-t border-border/30 bg-muted/20">
        <button
          onClick={(e) => {
            e.stopPropagation();
            // 预览=previewDeliverable 唯一链路（工作台打开，真实文件 URL 直开，
            // 与 message-views/制品库同一预览链）。
            void previewDeliverable(filePath, fileName, mimeType);
          }}
          data-media-preview
          className="flex items-center gap-1 px-2 py-1 rounded text-xs text-primary hover:bg-primary/10 transition-colors"
        >
          <Eye className="w-3 h-3" />
          预览
        </button>
        {/* 下载走 downloadDeliverable（fetch→blob→a.click handler 驱动），禁止裸 <a href>
            主导航：download 属性跨域（:8092）会被浏览器忽略 → 点击=页面导航到 docx URL，
            Electron 壳 will-navigate 会把它转成 workspace web-browser 标签页，
            webview 帧装载 docx 触发"下载文档"保存对话框（用户报障：点会话列表就弹下载）。
            blob 下载三端一致静默落盘，下载只由本按钮触发。 */}
        <a
          href={downloadUrl}
          download={fileName}
          role="button"
          onClick={async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await downloadDeliverable(filePath, fileName, mimeType);
          }}
          data-media-download
          className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:bg-muted/50 transition-colors"
        >
          <Download className="w-3 h-3" />
          下载
        </a>
        <button
          onClick={(e) => { e.stopPropagation(); copyToClipboard(filePath); }}
          className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:bg-muted/50 transition-colors"
        >
          <Copy className="w-3 h-3" />
          复制路径
        </button>
      </div>
    </div>
  );
}

// Main markdown content component
interface MarkdownContentProps {
  content: string;
  onCodeApply?: (code: string) => void;
}

const MarkdownContent = memo(function MarkdownContent({ content, onCodeApply }: MarkdownContentProps) {
  const { t } = useTranslation();

  const components = useMemo(() => ({
    code({ node, inline, className, children, ...props }: any) {
      const match = /language-(\w+)/.exec(className || '');
      const language = match ? match[1] : '';
      const code = String(children).replace(/\n$/, '');

      if (!inline && code) {
        if (language === 'mermaid') {
          return <MemoizedMermaid code={code} />;
        }
        return (
          <CodeBlock
            code={code}
            language={language}
            onApply={onCodeApply}
          />
        );
      }
      return <code className={className} {...props}>{children}</code>;
    },
    // P1 流式输出脱敏展示：密钥段落→可揭示胶囊（其余span透传）
    span: SecretAwareSpan,
    // 移动端表格=横滑不压扁（2026-12-04 返工：table-layout:fixed 把列压成渣）
    table: (props: any) => (
      <div className="overflow-x-auto max-w-full">
        <table {...props} />
      </div>
    ),
  }), [onCodeApply, t]);

  // MEDIA 标签拦截：文本段照常走 markdown 渲染，文件段渲染下载卡片（消息视图）
  // ── 单波浪号字面量（渲染层一处预处理，全消息流生效）────────────────────
  // 病灶：remark-gfm 把成对单 `~` 当删除线（~文字~），区间温标「-8~-2℃」两个
  // `~` 之间的正文被整段划掉。修法：渲染前把非删除线语法的 `~` 转义成 `\~`
  // （显示一字不差），`~~text~~` 删除线照旧。只转义文本段——MEDIA 文件路径
  // 可含 `~/`，转义会毁路径。禁逐条消息堵漏，本组件是聊天/群组/私聊/技能/
  // devlog/hud 全部消息流的唯一渲染入口，此处修一处全流生效。
  const segments = useMemo(
    () => extractMediaSegments(content).map((s) =>
      s.type === 'text' ? { ...s, text: escapeSingleTildes(s.text) } : s
    ),
    [content]
  );
  const hasMedia = useMemo(() => segments.some(s => s.type === 'file'), [segments]);

  if (hasMedia) {
    return (
      <div className="markdown-content">
        {segments.map((s, i) =>
          s.type === 'file' ? (
            <MediaFileCard key={`media-${i}`} filePath={s.filePath} />
          ) : s.text.trim() ? (
            <ReactMarkdown
              key={`md-${i}`}
              remarkPlugins={[remarkGfm, remarkAutolinkFix]}
              rehypePlugins={[rehypeSecretMask]}
              components={components}
            >
              {s.text}
            </ReactMarkdown>
          ) : null
        )}
      </div>
    );
  }

  return (
    <div className="markdown-content">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkAutolinkFix]}
        rehypePlugins={[rehypeSecretMask]}
        components={components}
      >
        {/* 无 MEDIA 时 segments 恒为单文本段（已做单波浪号转义） */}
        {segments.length > 0 && segments[0].type === 'text' ? segments[0].text : ''}
      </ReactMarkdown>
    </div>
  );
});

export default MarkdownContent;
