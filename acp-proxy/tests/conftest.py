"""pytest 全局隔离：失败落账/审计类副作用一律进临时库，禁写真实运行库。

根因（周期#83 例行探针实证）：make_agent/__new__ 构造的 SoulMateAgent 懒初始化
ToolRecoveryManager() 走默认真实库 ~/.hermes/soulmate/memory/tool_failures.db，
tests/test_turn_outcome.py 的 read_file 失败路径测试把 /tmp/pytest-of-climbing/...
的失败行落进了真实审计库（24 行污染，audit_trail_probe 例行抽查时暴露）。

TOOL_FAILURE_DB_PATH 是 tool_recovery.py 既有的官方覆盖机制（多个测试已单独
monkeypatch），这里统一由 autouse fixture 兜底——测试自己再 setenv 时以测试为准。
"""
import shutil
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
PLUGINS_DIR = REPO_ROOT / "plugins"
EXAMPLES_DIR = REPO_ROOT / "examples"


def make_plugins_dir(dst: Path) -> Path:
    """装配测试用插件扫描目录：plugins/ 真实插件 + examples/ 样板插件。

    运行时 plugins/ 不含样板（demo-greeter 已归位 examples/，防测试数据再生），
    但插件系统测试仍以样板为夹具——复制进临时目录扫描，不污染真实目录。
    """
    dst.mkdir(parents=True, exist_ok=True)
    candidates = list(PLUGINS_DIR.iterdir()) + [d for d in EXAMPLES_DIR.iterdir() if d.is_dir()]
    for src in candidates:
        if not src.is_dir() or src.name.startswith(".") or src.name == "__pycache__":
            continue
        shutil.copytree(src, dst / src.name, dirs_exist_ok=True)
    return dst


@pytest.fixture()
def plugins_dir(tmp_path) -> Path:
    return make_plugins_dir(tmp_path / "plugins")


@pytest.fixture(autouse=True)
def _isolate_tool_failure_db(tmp_path, monkeypatch):
    monkeypatch.setenv("TOOL_FAILURE_DB_PATH", str(tmp_path / "tool_failures.db"))


@pytest.fixture(autouse=True)
def _isolate_model_price_source(tmp_path, monkeypatch):
    """CostTracker 真价目源（OpenSoul model_price 表）测试隔离——禁读生产 opensoul.db。

    价目解析经 SOULMATE_MODEL_PRICE_DB 取真源路径；指不存在的临时路径 = 真价目缺席
    回落 MODEL_PRICING 兜底（需要真价目行为的用例自建临时 model_price 表再 setenv）。
    单例缓存同纪律重置，防跨测试绑旧路径。测试自己再 setenv 时以测试为准。
    """
    import agent.cost_tracker as ct
    monkeypatch.setenv("SOULMATE_MODEL_PRICE_DB", str(tmp_path / "opensoul-prices.db"))
    monkeypatch.setattr(ct, "_price_cache", {"loaded_at": 0.0, "prices": None})
    yield

@pytest.fixture(autouse=True)
def _isolate_experience_db(tmp_path, monkeypatch):
    """experiences 教训库测试隔离——禁读写真实 ~/.hermes/soulmate/memory/experiences.db。

    沉淀/检索都按 EXPERIENCE_DB_PATH 解析真源（ExperienceSink 与
    agent.experience_retrieval 同轴）：测试统一指临时库，需要真实行数断言的
    用例自建行。测试自己再 setenv 时以测试为准。
    """
    monkeypatch.setenv("EXPERIENCE_DB_PATH", str(tmp_path / "experiences.db"))
    yield


@pytest.fixture(autouse=True)
def _isolate_goal_db(tmp_path, monkeypatch):
    """持久目标库测试隔离（借鉴清单第 14 件）——禁写真实 data/session_goals.db。

    goal_store 按 SOULMATE_GOAL_DB 解析真源（每次现读零缓存）：测试统一指临时库；
    wakeup poll_once 等间接触达目标环的用例同样不许污染真实运行库。测试自己再
    setenv 时以测试为准。
    """
    monkeypatch.setenv("SOULMATE_GOAL_DB", str(tmp_path / "session_goals.db"))
    yield


@pytest.fixture(autouse=True)
def _isolate_memory_audit_db(tmp_path, monkeypatch):
    """memory_append 准入拒收审计（memory_audit GATE_REJECT）一律进临时库，
    禁写真实运行库 ~/.hermes/opensoul/hippo/long_term_memory.db。测试自己再
    setenv 时以测试为准。"""
    monkeypatch.setenv("SOULMATE_MEMORY_AUDIT_DB", str(tmp_path / "memory_audit.db"))


@pytest.fixture(autouse=True)
def _isolate_memory_write_gate(monkeypatch):
    """记忆写入审批门（Hermes 借鉴清单第 13 件）测试面隔离：SOULMATE_WRITE_GATE=off
    ——单测绝不打 live :8090 审批门（判定受 live 配置/连通性影响=假失败面）。要测
    门缝行为的用例按其 monkeypatch（注入 FakeGate 客户端）覆盖为准（NEST_DB 隔离
    先例同款）。"""
    monkeypatch.setenv("SOULMATE_WRITE_GATE", "off")


@pytest.fixture(autouse=True)
def _isolate_collab_side_effects(tmp_path, monkeypatch):
    """协作层副作用统一进临时目录，禁写真实运行库/组织表/成本台账。

    流程引擎审批闸会开协作工单（get_collab 单例缺省落 ~/openmate/data/collab-tasks），
    既有流程测试也走此路径——不隔离会把测试工单写进真实运行目录。
    测试自己再 setenv 时以测试为准。
    """
    monkeypatch.setenv("COLLAB_TASKS_DIR", str(tmp_path / "collab-tasks"))
    monkeypatch.setenv("COLLAB_COST_DB", str(tmp_path / "collab-costs.db"))
    monkeypatch.setenv("ORG_CHART_FILE", str(tmp_path / "org-chart.json"))
    monkeypatch.setenv("FLOW_RECEIPTS_FILE", str(tmp_path / "receipts.json"))
    monkeypatch.setenv("TOOL_CALL_AUDIT_FILE", str(tmp_path / "tool-call-audit.json"))
    from plugin.flow_collab import reset_collab
    from plugin.tool_governance import reset_governance
    reset_collab()          # 单例绑定本测试临时目录（防跨测试串写）
    reset_governance()      # 治理单例同纪律（审计台账/策略配置不串测试）
    yield
    reset_collab()
    reset_governance()


@pytest.fixture(autouse=True)
def _isolate_skill_runtime_data(tmp_path, monkeypatch):
    """P0 技能自动命中运行时数据统一进临时目录，禁写真实运行库。

    既有测试跑真实注入路径（如 test_token_attribution_wiring）会触发命中记账/
    装载收据/嵌入缓存落盘——不隔离会写进 acp-proxy/data/ 真实运行数据。
    三路径按 env 解析（skill_feedback/skill_load_verify/skill_semantic），
    单例重置防跨测试绑旧路径。测试自己再 setenv/构造隔离实例时以测试为准。
    """
    monkeypatch.setenv("SOULMATE_SKILL_LEDGER", str(tmp_path / "skill_hit_ledger.json"))
    monkeypatch.setenv("SOULMATE_SKILL_LOAD_RECEIPTS", str(tmp_path / "skill_load_receipts.jsonl"))
    monkeypatch.setenv("SOULMATE_SKILL_EMBED_CACHE", str(tmp_path / "skill_embed_cache.json"))
    import agent.skill_feedback as sfb
    import agent.skill_semantic as ss
    monkeypatch.setattr(sfb, "_LEDGER", None)   # 单例重建绑定本测试临时路径
    monkeypatch.setattr(ss, "_EMBEDDER", None)
    yield


@pytest.fixture(autouse=True)
def _isolate_long_task_autonomy_db(tmp_path, monkeypatch):
    """P0 长任务自治检查点/轨迹库统一进临时目录，禁写真实运行库 data/long_task_autonomy.db。

    既有测试跑 _prompt_inner 复杂任务路径会触发 _bind_long_task 检查点落盘——
    不隔离会写进 acp-proxy/data/ 真实运行数据（repo 铁律：测试禁写真实运行库）。
    DB_PATH 为模块级默认值，直接 monkeypatch 模块属性（CheckpointStore 调用时读）。
    """
    import agent.long_task_autonomy as lta
    monkeypatch.setattr(lta, "DB_PATH", tmp_path / "long_task_autonomy.db")
    monkeypatch.setenv("ACP_LONG_TASK_DB", str(tmp_path / "long_task_autonomy.db"))
    yield


@pytest.fixture(autouse=True)
def _isolate_opensoul_memory_api(monkeypatch):
    """SoulMate 记忆 write-through/search 统一调 OpenSoul API（收敛版 2026-11-20）
    ——测试一律指向不可路由的本地端口，禁写真实 :8090 OpenSoul 生产 LTM/召回
    账本（repo 铁律：测试禁写真实运行库）。需要行为断言的用例自行 monkeypatch
    urllib.request.urlopen（以测试为准）。
    """
    monkeypatch.setenv("SOULMATE_OPENSOUL_URL", "http://127.0.0.1:1")
    yield


@pytest.fixture(autouse=True)
def _isolate_skill_distill(tmp_path, monkeypatch):
    """P2 任务收尾自检沉淀运行时数据隔离（repo 铁律：测试禁写真实运行库）。

    skill_distill 的自检账本与自动沉淀的 SKILL.md 都会落盘——不隔离会写进真实
    data/skill_distill_audit.jsonl 与 ~/.openmate/skill-library（skill_save 真身库）。
    两路径按 env 解析（SOULMATE_SKILL_DISTILL_AUDIT / _LIBRARY），单例重置防跨
    测试绑旧路径。测试自己再 setenv/构造隔离实例时以测试为准。
    """
    monkeypatch.setenv("SOULMATE_SKILL_DISTILL_AUDIT", str(tmp_path / "skill_distill_audit.jsonl"))
    monkeypatch.setenv("SOULMATE_SKILL_DISTILL_LIBRARY", str(tmp_path / "skill-library"))
    import agent.skill_distill as sd
    monkeypatch.setattr(sd, "_distiller_singleton", None)  # 单例重建绑定本测试临时路径
    import agent.skill_offer as so
    monkeypatch.setattr(so, "_offer_singleton", None)   # 语义top3单例同纪律
    monkeypatch.setattr(so, "_offer_embedder", None)    # 嵌入器缓存路径随 env 重建
    # 嵌入HTTP端点同样隔离（skill_offer 暖索引/查询会真调 :8090/:11434——测试禁触
    # 生产服务）：指向不可路由端口，全链失败→hash 兜底（秒失败不拖慢测试）。
    import agent.skill_semantic as ss
    monkeypatch.setattr(ss, "OPENSOUL_EMBED_URL", "http://127.0.0.1:1/api/gland/embed")
    monkeypatch.setattr(ss, "OLLAMA_EMBED_URL", "http://127.0.0.1:1/api/embed")
    yield
