'use client';
import { cn } from '../lib/utils';
import { insertTableMarkdown } from '../lib/cm-table-preview';
import { Tip } from './tip';

/**
 * ChatComposer —— 聊天输入框统一壳（2026-11-21 抽入 openface；agent 会话/群组/私聊
 * 一处实现）：圆角卡片 > 编辑器槽 > 展开区槽 > 单行工具条（左媒体钮+右动作钮）。
 * SmartPrompt 与各聊天窗全部渲染此壳——任何消费方不得再自定义输入框外观。
 */

/** 输入框工具条统一按钮（表情/收藏/文件/✨/清空…所有聊天输入框共用一款样式）
 * 提示=Tip 全站统一标准（.om-tip，2026-12-17 用户拍板替换原生 title 丑提示：
 * 「旁边清空输入的 tips 样式是最难看的」）——title 文案即提示内容，禁再回原生 title。 */
export function ChatToolButton({
  title,
  onClick,
  disabled,
  className = '',
  children,
}: {
  title?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const button = (
    <button
      type="button"
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className={cn('p-1.5 rounded hover:bg-muted/30 text-muted-foreground/40 hover:text-muted-foreground transition-colors', className)}
    >
      {children}
    </button>
  );
  if (!title) return button;
  return (
    <Tip content={title} side="top">
      {button}
    </Tip>
  );
}

export interface ChatComposerProps {
  className?: string;
  onPaste?: React.ClipboardEventHandler<HTMLDivElement>;
  /** 编辑器槽（CodeMirror/textarea 等，贴在壳内 p-3 区） */
  editor: React.ReactNode;
  /** 编辑器下方展开区槽（AI 字段等；不传不渲染） */
  extra?: React.ReactNode;
  /** 工具条左槽（媒体类按钮） */
  footerLeft?: React.ReactNode;
  /** 工具条右槽（发送键设置/模式/清空/发送等） */
  footerRight?: React.ReactNode;
}

/** Excel/网页表格粘贴=保表（2026-12-25 用户定案「粘贴豆包输入框显示的依然是表格」
 * 「豆包发出去的时候也是表格」——此前只认剪贴板位图，表格被拍扁成图）：剪贴板
 * text/html 含 <table> 时优先转 GFM 表格就地入编辑器（行/列/表头结构保真，发送即
 * 渲染成表格）；无表内容交还消费方 onPaste（贴图语义等）；再无则浏览器默认粘贴。
 * 真源在此（openface），三端同源同行为，禁消费端另写粘贴偏好。 */
export function htmlTableToMarkdown(html: string): string | null {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const table = doc.querySelector('table');
    if (!table) return null;
    const rows = Array.from(table.querySelectorAll('tr')).map(tr =>
      Array.from(tr.querySelectorAll('th,td')).map(cell =>
        (cell.textContent || '').trim().replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
      )
    ).filter(r => r.length > 0);
    if (rows.length === 0) return null;
    const width = Math.max(...rows.map(r => r.length));
    const pad = (r: string[]) => r.concat(Array(Math.max(0, width - r.length)).fill(''));
    const head = pad(rows[0]);
    return [
      `| ${head.join(' | ')} |`,
      `| ${Array(width).fill('---').join(' | ')} |`,
      ...rows.slice(1).map(r => `| ${pad(r).join(' | ')} |`),
    ].join('\n');
  } catch { return null; }
}

export function ChatComposer({ className, onPaste, editor, extra, footerLeft, footerRight }: ChatComposerProps) {
  // 表格优先粘贴（真源行为）：命中表格即入编辑器并终止；否则交还消费方 onPaste。
  // 挂 onPasteCapture=捕获相抢先（2026-12-25 用户报「粘贴进去是重复的」根修）：编辑器槽
  // （CodeMirror 等）自带粘贴处理挂在目标元素上，冒泡相的 React onPaste 跑在它之后——
  // 真 Excel 剪贴板带 text/plain，编辑器先插一份、我们再插一份=重复；捕获相拦截+
  // preventDefault 后编辑器原生粘贴不触发，仅插入一份。
  // ── 发送渲染根修（2026-12-25 复测两尾）：插入通道改 insertTableMarkdown——
  // ① CM6 槽走 findFromDOM→事务直插（execCommand insertText 有状态不同步/换行
  //   拍扁风险，拍扁后发送消息=单行管道文本、GFM 不成表=发送后表格以文本出现）；
  // ② 表格块行隔离：行中粘贴（首行粘在既有文字后，如「看看：| 名称 | 数量 |」）
  //   GFM 判列数不齐/段落续行不成表（真机复现 table_count=0）——插入时补空行保
  //   首行/末行独立成行，发送必渲染成 <table>。
  const handlePaste: React.ClipboardEventHandler<HTMLDivElement> = (e) => {
    const html = e.clipboardData?.getData('text/html') || '';
    const md = html ? htmlTableToMarkdown(html) : null;
    if (md) {
      e.preventDefault();
      e.stopPropagation();
      const el = e.target as HTMLElement | null;
      if (el) insertTableMarkdown(el, md);
      return;
    }
    onPaste?.(e);
  };
  return (
    <div
      className={cn('om-composer border border-border rounded-xl bg-background transition-all h-full flex flex-col', className)}
      onPasteCapture={handlePaste}
    >
      {/* 编辑区 */}
      <div className="p-3 flex-1 min-h-0">{editor}</div>
      {/* 展开区（AI 字段等） */}
      {extra}
      {/* 工具条：单行，左媒体钮 / 右动作钮 */}
      <div className="flex items-center gap-0.5 px-2 py-1.5">
        {footerLeft}
        <div className="flex-1" />
        {footerRight}
      </div>
    </div>
  );
}
