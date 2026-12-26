'use client';

// 输入模式切换钮（微信/豆包式，原麦克风钮键位、恒 h-9 w-9=36px 不跳宽）：
// 点一下 文字输入 ↔ 语音输入 切换，图标随模式变：文字模式显 Mic（点进语音），
// 语音模式显 Keyboard（点回文字）。模式状态由调用方持久（会话级）。
// 语音模式下输入区顶替为「按住 说话」大按钮（HoldToTalkButton），本钮只管切换。
// WCAG AA（图形对象≥3:1，16 主题逐一程序化计算）：fg 配对=亮主题族纯白（最低 obsidian-cyan-light
// 3.49）、暗主题族深墨 #1e1e2e（最低 nord-night 4.02）——经 globals.css 的 --voice-wave-fg
// 挂 .dark 主题类切换（dark: 变体只看系统偏好，不可用）。状态经 aria-label/title 传达。
// 触屏热区（design-spec §六：触屏 44pt、命中区用透明 padding 扩展、禁放大视觉图形）：
// 视觉恒 36px，after 伪元素向外扩 4px → 命中区 44×44（伪元素命中并入按钮本体）。

import { Keyboard, Mic, Square } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface InputModeToggleProps {
  /** 当前输入模式：text=文字输入（钮显麦克风，点击进语音）；voice=语音输入（钮显键盘，点击回文字） */
  mode: 'text' | 'voice';
  onToggle: () => void;
  /** 生成中：圆形不变，图标换成实心方块=停止钮（2026-12-26 用户逐字规格） */
  loading?: boolean;
  /** 停止当前回合（loading 时点击） */
  onStop?: () => void;
  className?: string;
}

export function InputModeToggle({ mode, onToggle, loading = false, onStop, className }: InputModeToggleProps) {
  const isText = mode === 'text';
  const stopping = loading && !!onStop;
  return (
    <button
      type="button"
      onClick={stopping ? onStop : onToggle}
      title={stopping ? '停止生成' : isText ? '切换到语音输入（按住说话）' : '切换到文字输入'}
      aria-label={stopping ? '停止生成' : isText ? '切换到语音输入' : '切换到文字输入'}
      className={cn(
        'flex shrink-0 items-center justify-center h-9 w-9 rounded-full transition-colors relative',
        // 命中区 44×44（视觉 36 不放大）：透明 after 向外扩 4px，命中并入按钮本体
        "after:absolute after:-inset-1 after:rounded-full after:content-['']",
        'text-[color:var(--voice-wave-fg)] bg-primary hover:bg-primary/90 active:bg-primary/80',
        className,
      )}
    >
      {stopping ? <Square className="w-4 h-4 fill-current" /> : isText ? <Mic className="w-4 h-4" /> : <Keyboard className="w-4 h-4" />}
    </button>
  );
}
