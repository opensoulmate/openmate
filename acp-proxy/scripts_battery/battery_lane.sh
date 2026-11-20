#!/bin/bash
# battery_lane.sh — 16-agent 系统测试车道（每车道内顺序跑，跨车道并行）。
# 用法: bash battery_lane.sh <agent> [<agent> ...]
# 每 agent: ① deep_test_agent 全套（basic/multiturn/tool/file/skill/interrupt/
# concurrency/degrade）② e2e_message_persistence 会话四态钉（切走回来/F5/消息四项）。
set -u
cd /home/climbing/openmate/acp-proxy
OUT=/home/climbing/openmate/docs/reports/evidence/battery-20261121
mkdir -p "$OUT"
for agent in "$@"; do
  echo "=== $(date +%T) $agent deep_test start ==="
  DEEP_TURN_TIMEOUT=120 python3 deep_test_agent.py "$agent" \
      --tests basic,multiturn,tool,file,skill,interrupt,concurrency,degrade \
      > "$OUT/deep-$agent.log" 2>&1
  echo "=== $(date +%T) $agent deep_test exit=$? ==="
  echo "=== $(date +%T) $agent persist start ==="
  python3 e2e_message_persistence.py "$agent" > "$OUT/persist-$agent.log" 2>&1
  echo "=== $(date +%T) $agent persist exit=$? ==="
done
echo "LANE DONE: $*"
