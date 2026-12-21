import asyncio, time, httpx, os, json

base_url = os.environ.get("OPENAI_BASE_URL")
api_key = os.environ.get("OPENAI_API_KEY", "")
model = os.environ.get("OPENAI_MODEL", "mimo-v2.6-pro")

async def ttft(messages, label, n=3):
    results = []
    for i in range(n):
        t0 = time.time()
        first = None
        total = None
        try:
            async with httpx.AsyncClient(base_url=base_url, headers={"Authorization": f"Bearer {api_key}", "Accept-Encoding": "identity"}, timeout=httpx.Timeout(connect=10, read=60, write=10, pool=10)) as c:
                async with c.stream("POST", "/chat/completions", json={"model": model, "messages": messages, "max_tokens": 32, "stream": True}) as r:
                    async for line in r.aiter_lines():
                        if line.startswith("data: ") and line != "data: [DONE]":
                            if first is None:
                                first = time.time() - t0
                            total = time.time() - t0
            results.append((round(first,2) if first else None, round(total,2) if total else None))
        except Exception as e:
            results.append((None, str(e)[:80]))
    return {"label": label, "runs": results}

async def main():
    out = []
    out.append(await ttft([{"role": "user", "content": "你好"}], "极简prompt"))
    big_sys = "你是SoulMate。" + ("记忆内容测试。" * 800)
    out.append(await ttft([{"role": "system", "content": big_sys}, {"role": "user", "content": "你好"}], "大system约8KB"))
    huge_sys = "你是SoulMate。" + ("记忆内容测试。" * 3200)
    out.append(await ttft([{"role": "system", "content": huge_sys}, {"role": "user", "content": "你好"}], "超大system约32KB"))
    print(json.dumps(out, ensure_ascii=False))

asyncio.run(main())
