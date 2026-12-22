'use client';
// 本机/远程连接标识——全站唯一实现（agent 管理页列表 + 对话页会话树同款徽标，
// 同组件复用禁两套脸，2026-12-17 用户「在agent管理中应该有，在对话页面的列表里
// 应该也得有」）。悬浮显连接地址=全站统一 Tip（.om-tip 标准壳，禁自造 tooltip
// 样式）；徽标形制=既有状态药丸（rounded-full text-label-sm border）同款，禁新样式。
import { Monitor, Globe } from 'lucide-react';
import { Tip } from '@opensoulmate/openface';
import { useTranslation } from 'react-i18next';

export function AgentConnectionBadge({ origin, addr, className }: { origin?: string; addr?: string; className?: string }) {
  const { t } = useTranslation();
  const remote = origin === 'remote';
  const label = remote ? t('agents.originRemote', '远程') : t('agents.originLocal', '本机');
  const address = addr || '127.0.0.1';
  return (
    <Tip content={`${t('agents.connectionAddr', '连接地址')}: ${address}`} side="top">
      <span
        data-testid="agent-connection-badge"
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-label-sm border shrink-0 ${
          /* 徽标=既有软徽标规则（半透明彩底 + 同系亮字 + 发丝描边）：底是 15% 系色浅底，
             字取语义 token 色（对浅底过 AA）；禁实心底+同色字（2026-12-22 误伤教训） */
          remote ? 'bg-info/15 text-info border-info/30' : 'bg-success/15 text-success border-success/30'
        } ${className || ''}`}
      >
        {remote ? <Globe className="w-3 h-3" strokeWidth={1.5} /> : <Monitor className="w-3 h-3" strokeWidth={1.5} />}
        {label}
      </span>
    </Tip>
  );
}
