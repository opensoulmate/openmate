// 字母选项卡解析（2026-11-25 选项制：能点选的界面点选、文本面回复字母）
// 产品卡片（task_triage 转群/起流程提议、flow_notify 审批催办等）发的是纯文本
// A/B/C 卡——此解析器把同一份文本识别成可点选菜单，微信等文本面不受影响。
// 严格防误判：选项必须从 A 起连续、标签短、选项后不得再有正文行。

export interface LetterChoice { id: string; label: string; }
export interface LetterCard { question: string; choices: LetterChoice[]; }

export function parseLetterCard(text: string): LetterCard | null {
  if (!text || text.length > 800) return null;
  // 兼容旧单行卡："A. 批准  B. 驳回  C. 稍后再催"——选项间双空格拆行
  const normalized = text.replace(/[ \t]{2,}(?=[A-Da-d][.．、])/g, '\n');
  const lines = normalized.split('\n');
  const optRe = /^\s*([A-Da-d])\s*[.．、]\s*(.+?)\s*$/;
  const choices: LetterChoice[] = [];
  const qLines: string[] = [];
  let collecting = false;
  for (const line of lines) {
    const m = line.match(optRe);
    const expect = String.fromCharCode(65 + choices.length); // A/B/C/D 连续
    if (m && m[1].toUpperCase() === expect) {
      const label = m[2].trim();
      if (!label || label.length > 60) return null;
      choices.push({ id: expect, label });
      collecting = true;
    } else if (m && collecting) {
      return null; // 选项断序=不是选项卡
    } else if (!collecting) {
      qLines.push(line);
    } else {
      const t = line.trim();
      if (t === '' || t.startsWith('（')) continue; // 空行/脚注（"回复字母即可"）
      return null; // 选项之后还有正文=不是选项卡
    }
  }
  if (choices.length < 2) return null;
  return { question: qLines.join('\n').trim() || '请选择：', choices };
}
