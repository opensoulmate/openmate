'use client';

// 圆形语音按钮（输入栏右侧、原发送按钮键位）：点击=开始说话，再点=结束并转写进输入框。
// 状态全靠视觉语言（微信语音式，无文字提示）：静默=麦克风图标；录音/转写=按钮内波浪纹动画。
// 录音=destructive 红底快波（实况），转写=primary 底慢波（处理中）；固定 w-9 不跳宽（393 适配）。
// WCAG AA（图形对象≥3:1，16 主题逐一程序化计算）：fg 配对=亮主题族纯白（最低 obsidian-cyan-light
// 3.49）、暗主题族深墨 #1e1e2e（最低 nord-night 录音红 4.02）；暗主题语义 fg #f8f8f2 只有 2.25 不用。
// 按钮实心底色与页面背景对比全部 ≥3:1（暗 红4.53/紫5.90 抽样）。
// 状态经 aria-label/title 传达（无可见文字≠无无障碍信息）。

import { Mic } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { VoiceInputStatus } from '@/hooks/use-voice-input';

export interface MicWaveButtonProps {
  /** 录音状态：idle=麦克风图标；recording/transcribing=波浪纹（转速区分） */
  status: VoiceInputStatus;
  onClick: () => void;
  className?: string;
}

const STATUS_META: Record<VoiceInputStatus, { label: string; title: string }> = {
  idle: { label: '语音输入', title: '语音输入（点击开始说话，再点结束并转文字进输入框）' },
  recording: { label: '结束录音并转文字', title: '结束录音并转文字' },
  transcribing: { label: '正在转写语音', title: '正在转写语音' },
};

// 4 根波纹柱的起始相位（负 delay 首帧即有形态，不闪平线）
const BAR_DELAYS = ['-0.36s', '-0.18s', '-0.05s', '-0.24s'];

export function MicWaveButton({ status, onClick, className }: MicWaveButtonProps) {
  const meta = STATUS_META[status];
  const active = status !== 'idle';
  return (
    <button
      type="button"
      onClick={onClick}
      title={meta.title}
      aria-label={meta.label}
      className={cn(
        'flex items-center justify-center h-9 w-9 rounded-full transition-colors',
        // fg 配对规则（全 16 主题实算≥3:1）：亮主题族白字（最低 3.49），暗主题族深墨字（最低 4.02）
        // ——经 globals.css 的 --voice-wave-fg 挂 .dark 主题类切换（dark: 变体只看系统偏好，不可用）
        'text-[color:var(--voice-wave-fg)]',
        status === 'idle' && 'bg-primary hover:bg-primary/90 active:bg-primary/80',
        status === 'recording' && 'bg-destructive hover:bg-destructive/90',
        status === 'transcribing' && 'bg-primary',
        className,
      )}
    >
      {active ? (
        <span className="flex items-center gap-[2px]" aria-hidden="true">
          {BAR_DELAYS.map((delay) => (
            <span
              key={delay}
              className="mic-wave-bar block h-3.5 w-[2.5px] rounded-full bg-current"
              style={{ animationDelay: delay, animationDuration: status === 'recording' ? '0.9s' : '1.5s' }}
            />
          ))}
        </span>
      ) : (
        <Mic className="w-4 h-4" />
      )}
    </button>
  );
}
