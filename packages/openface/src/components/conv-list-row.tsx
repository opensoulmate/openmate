'use client';

// ── 会话列表行标准件（v3.7 微信式行律，2026-12-24 用户拍板）────────────────
// 真源铁律（openmate-design-apply）：排版规格唯一实现=styles/face-tier.css（.om-conv-*）：
// 行高 54（=头像 1.5 倍）、头像 36（=右侧两行文字总高 20+16，上下缘对齐）、图文距 14、
// 左留白 12（树形缩进行 32/48 走 indent 档）、名字 14/20（=消息 11/16 的 1.27 倍）、
// 三阶字色（名字 100/消息 72/时间 60，token 随主题）、未读=头像右上角红点、行间零边线。
// 页面只绑内容/行为（avatar/label/sub/unread/actions/onClick），样式零覆写——
// 数据位（data-slot="conv-*"）供样式与验收探针同一锚点。

import * as React from 'react';
import { SuperAvatar } from './super-ellipse';

export interface ConvListRowProps {
  /** 头像位（36×36 等高档——ConvAvatar/ConvIconAvatar 或自定义节点） */
  avatar: React.ReactNode;
  /** 名字行（14/20，100 档；可嵌徽标等内容节点） */
  label: React.ReactNode;
  /** 副行（11/16）：消息（72 档）或时间（60 档），见 subTone */
  sub?: React.ReactNode;
  /** 副行语义：msg=消息行（缺省）/ time=时间行 */
  subTone?: 'msg' | 'time';
  /** 未读数：>0 → 头像右上角红点（点击直达，计数留 title/aria） */
  unread?: number;
  onUnreadClick?: (e: React.MouseEvent) => void;
  /** 选中态=主色 12% 面阶 + 名字主色 */
  active?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  /** 行首（树形 chevron 等，不参与等高档） */
  leading?: React.ReactNode;
  /** 行尾动作位（计数/按钮，绝不撑行高） */
  actions?: React.ReactNode;
  /** 树形缩进档：0=顶格 12px（缺省）/ 1=树内一级 32px / 2=树内二级 32px（lg 48px） */
  indent?: 0 | 1 | 2;
  title?: string;
}

/** 会话列表行（微信式两栏：头像 | 双行文字块 + 行首/行尾槽） */
export function ConvListRow({
  avatar, label, sub, subTone = 'msg', unread, onUnreadClick,
  active, onClick, leading, actions, indent = 0, title,
}: ConvListRowProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      title={title}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter') onClick?.(e as unknown as React.MouseEvent); }}
      data-slot="conv-row"
      data-lines={sub != null ? '2' : '1'}
      data-indent={indent}
      data-active={active ? 'true' : undefined}
      className="om-conv-row group"
    >
      {leading}
      <span data-slot="conv-avatar" className="om-conv-avatar">
        {avatar}
        {unread != null && unread > 0 && (
          <button
            type="button"
            data-slot="conv-unread-dot"
            className="om-conv-unread-dot"
            title={`${unread} 条未读`}
            aria-label={`${unread} 条未读`}
            onClick={(e) => { e.stopPropagation(); onUnreadClick?.(e); }}
          />
        )}
      </span>
      <span data-slot="conv-text" className="om-conv-text">
        <span data-slot="conv-name" className="om-conv-name">{label}</span>
        {sub != null && (
          <span
            data-slot={subTone === 'time' ? 'conv-time' : 'conv-msg'}
            className={subTone === 'time' ? 'om-conv-time' : 'om-conv-msg'}
          >
            {sub}
          </span>
        )}
      </span>
      {actions}
    </div>
  );
}

/** 36 头像位（超椭圆圆角方形——squircle 白名单「头像」档，v3.6 拍板⑥）。
 *  fallback 传字符串=姓氏字母（字级在 .om-conv-avatar-fallback，禁页面自带字级） */
export function ConvAvatar({ src, alt, fallback, bg }: {
  src?: string | null;
  alt?: string;
  fallback?: React.ReactNode;
  bg?: string;
}) {
  const fb = typeof fallback === 'string'
    ? <span className="om-conv-avatar-fallback">{fallback}</span>
    : fallback;
  return <SuperAvatar size={36} src={src} alt={alt} fallback={fb} bg={bg} />;
}

/** 36 图标块（群组/会话图标位：主色 20% 面阶 + 16 图标） */
export function ConvIconAvatar({ icon }: { icon: React.ReactNode }) {
  return <span className="om-conv-icon-avatar">{icon}</span>;
}
