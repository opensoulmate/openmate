'use client';
import { useState, useEffect } from 'react';
import { Bot, CheckCircle, XCircle, Loader2, Cpu, MessageSquare, Code2, Terminal, Workflow, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getApiBaseUrl, getToken } from '@/lib/api-client';
import { chatEntryAllowed } from '@/lib/chat-entry-filter';

const getApiUrl = () => getApiBaseUrl();

interface AgentInfo {
  id: string;
  name: string;
  description: string;
  available: boolean;
  binary: string;
}

// Agent visual config
const AGENT_STYLES: Record<string, { icon: typeof Bot; gradient: string; accent: string }> = {
  hermes: { icon: Workflow, gradient: 'from-cyan-500 to-blue-600', accent: 'text-info' },
  mimo: { icon: Zap, gradient: 'from-purple-500 to-pink-600', accent: 'text-primary' },
  claude: { icon: MessageSquare, gradient: 'from-orange-500 to-red-600', accent: 'text-orange-400' },
  codex: { icon: Code2, gradient: 'from-emerald-500 to-teal-600', accent: 'text-success' },
  aider: { icon: Bot, gradient: 'from-pink-500 to-rose-600', accent: 'text-pink-400' },
};

interface AgentSelectorProps {
  onSelect: (agent: AgentInfo) => void;
  selectedAgent: AgentInfo | null;
}

export function AgentSelector({ onSelect, selectedAgent }: AgentSelectorProps) {
  const { t } = useTranslation();
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadAgents();
  }, []);

  const loadAgents = async () => {
    setLoading(true);
    try {
      const token = getToken();
      const res = await fetch(`${getApiUrl()}/api/agent-proxy/agents`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.ok) {
        const data = await res.json();
        setAgents(data);
      }
    } catch (e) {
      console.error('Failed to load agents:', e);
    }
    setLoading(false);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  // 对话入口准入（用户令：需要凭据/不可用的不出现在对话里）：只留真能收发消息的
  // agent（装+凭据+可用），其余直接不显示——零分类措辞（不灰标不解释不贴标签）
  const available = agents.filter((a) => chatEntryAllowed(a.id, a));

  return (
    <div className="flex flex-col h-full">
      <div className="px-6 py-4 border-b">
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Bot className="w-5 h-5 text-primary" />
          {t('agent.selectAgent')}
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          {t('agent.selectDesc')}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {/* Available agents */}
        {available.length > 0 && (
          <div className="mb-6">
            <div className="grid grid-cols-1 gap-2">
              {available.map(agent => {
                const style = AGENT_STYLES[agent.id] || { icon: Bot, gradient: 'from-gray-500 to-gray-600', accent: 'text-gray-400' };
                const Icon = style.icon;
                const isSelected = selectedAgent?.id === agent.id;

                return (
                  <button
                    key={agent.id}
                    onClick={() => onSelect(agent)}
                    className={`group relative w-full text-left p-4 rounded-xl border transition-[box-shadow,border-color,background-color] duration-fast ease-fast hover:shadow-float ${
                      isSelected
                        ? 'border-primary bg-primary/5 shadow-sm ring-1 ring-primary/30'
                        : 'border-border bg-card hover:border-primary/50'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-10 h-10 rounded-lg bg-gradient-to-br ${style.gradient} flex items-center justify-center shadow-sm`}>
                        <Icon className="w-5 h-5 text-white" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm">{agent.name}</span>
                          {isSelected && <CheckCircle className="w-4 h-4 text-primary" />}
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
                          {agent.description}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {agents.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <Bot className="w-12 h-12 mb-3 opacity-30" />
            <p className="text-sm">{t('agent.noneDetected')}</p>
            <p className="text-xs mt-1">{t('agent.installHint')}</p>
          </div>
        )}
      </div>
    </div>
  );
}
