"""qa_gate — 纯问答轻量判定（零 LLM、零网络、纯规则，微秒级）。

背景（2026-12-21 首字延迟治理·逐段插桩实证）：纯问答回合在主 LLM 之前串行走
两个辅助 LLM 往返——隐式判级（plugin.task_triage.analyze_level，2~4s）与任务
规划（task_engine.TaskPlanner.plan 的 LLM 拆解，~2s）——挡在首字前，且纯问答
的判级结果恒为「小=直接办」、规划结果恒为「needs_planning=false」。

本模块给出**保守**的「确定是纯问答」判定：只有明显信息型问答/寒暄才放行
（调用方据此跳过辅助 LLM）。带任何任务动作词、协作/流程特征词、长文本一律
判定 False——照走原 LLM 判级/规划路径，语义零变化。

判定语义与既有降级路径对齐：
- 判级：跳过 LLM 的输出=「小任务→None（SoulMate 直接办）」，与 analyze_level
  判 small 的可观测行为完全一致；中/大升级仍只由 LLM 高置信判词触发（不变）。
- 规划：跳过 LLM 的输出=「needs_planning=false → 简单任务 TaskPlan」，与
  PLANNING_PROMPT 判 simple 的产物一致；且只在无活跃计划时生效（有活跃计划的
  continue/new 裁决仍走 LLM，续任务语义不变）。
"""
from __future__ import annotations

import re

# 任务动作词（出现任一=不是纯问答，交给 LLM 判级/规划）
_ACTION_RE = re.compile(
    r"帮我|请把|请给|请写|请生成|请创建|请修改|请删除|请部署|请安装|请执行|请运行|请发送|"
    r"修改|创建|新建|删除|部署|安装|执行|运行|生成|下载|上传|配置|发送|编写|修复|优化|重构|"
    r"实现|搭建|迁移|备份|整理|设计|开发|排版|起个草稿|写一份|写一个|写个|做一个|做个|"
    r"改一下|润色|总结一下|翻译一下这个|帮我要|抢|下单|付款|定时|自动执行|批量"
)

# 协作/流程/调研等中大任务特征（与 plugin.task_triage.heuristic_level 关键词同源）
_COLLAB_RE = re.compile(
    r"流程|审批|工单|预算|每周|每月|每天定时|例行|长期|自动化流水线|多部门|合规|pipeline|"
    r"发布保障|对账|对比|调研|分析|方案|策划|评审|设计|规划|选型|报告|拆解|多个|优劣|建议"
)

# 问句形态（句尾疑问词/问号，或疑问起手/信息型动词起手）
_QUESTION_TAIL_RE = re.compile(r"[？?]\s*$|吗\s*$|呢\s*$|嘛\s*$")
_QUESTION_HEAD_RE = re.compile(
    r"^(请问|麻烦问|想问|什么是|啥是|啥叫|为什么|为啥|怎么|如何|是不是|能不能|能否|有没有|"
    r"是谁|哪个|哪些|多少|几点|哪儿|哪里|为何|解释|介绍一下|说说|讲讲|告诉我|说一下|"
    r"聊一聊|你知道|我想知道|求教|科普|啥时候|什么时候)"
)
# 信息型句中形态（如「请用一句话解释什么是X。」——陈述句尾但本质是问答）
_QUESTION_MID_RE = re.compile(r"是什么|什么是|为什么|怎么理解|如何理解|有什么区别|区别是什么")

# 寒暄/短对话（短且无动作词=纯对话，与既有 len<6 短消息不判同一语义，稍放宽）
_GREETING_RE = re.compile(r"^(你好|您好|hi|hello|嗨|哈喽|在吗|在不在|谢谢|感谢|好的|收到|"
                          r"嗯嗯|嗯|哦|ok|okay|辛苦了|晚安|早上好|中午好|下午好|晚上好)[!！.。~～\s]*$",
                          re.IGNORECASE)

MAX_QA_LEN = 200


def is_lightweight_qa(text: str) -> bool:
    """确定纯问答/寒暄 → True（调用方可跳过辅助 LLM 判级/规划）。

    保守原则：拿不准一律 False（走原 LLM 路径，语义零变化）。
    概念问句（「什么是动态规划」「什么是审批流程」）里的协作词是概念名的一部分
    ——有概念问句形态时协作词不否决（动作词仍一票否决）。
    """
    t = (text or "").strip()
    if not t or len(t) > MAX_QA_LEN:
        return False
    if _ACTION_RE.search(t):
        return False
    if _GREETING_RE.match(t):
        return True
    if len(t) <= 12 and not _COLLAB_RE.search(t):
        # 短对话（「今天天气如何」「解释下堆栈」等），无动作词/协作特征
        return True
    q_shape = bool(
        _QUESTION_TAIL_RE.search(t)
        or _QUESTION_HEAD_RE.match(t)
        or _QUESTION_MID_RE.search(t)
    )
    if not q_shape:
        return False
    if _COLLAB_RE.search(t) and not _QUESTION_MID_RE.search(t):
        return False
    return True
