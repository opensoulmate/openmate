'use client';
import { cn } from '../lib/utils';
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

export function ChatComposer({ className, onPaste, editor, extra, footerLeft, footerRight }: ChatComposerProps) {
  return (
    <div
      className={cn('om-composer border border-border rounded-xl bg-background transition-all h-full flex flex-col', className)}
      onPaste={onPaste}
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
