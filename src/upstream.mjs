/**
 * 上游版本卡（`oh-my-dsh/dsh-plugin-upgrade-skill`，MIT）：只读本地**派生快照**。
 *
 * 它回答的是「这段升级有没有人写过已知的坑」，**不是**「能不能加载」——
 * 准入永远看内核规则（compat.mjs）。所以"没有这一段的卡"必须显示成 uncovered，
 * 绝不能因为"没人写过"就显示成通过。
 *
 * v0.1.0 只接"覆盖范围"：数清 from→to 要过几段、其中几段有卡。
 * 卡片正文与触点扫描押后（见 02-设计与决策 3.3）。
 */

import fs from 'node:fs';

export function loadCards(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.kind !== 'dsh-upgrade-skill-cards-snapshot' || !Array.isArray(data.edges)) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * 沿走廊边从 `from` 走到 `to`，逐段标出有没有卡。
 * 走廊是"相邻版本"的有向边；走不到（缺边、方向反了、目标不在走廊里）时如实返回 gaps。
 */
export function planSegments(snapshot, from, to, semver) {
  if (!snapshot) return { total: 0, covered: 0, uncovered: 0, segments: [], error: null, cardsVersion: null };
  const cardsVersion = snapshot.source?.commit ? String(snapshot.source.commit).slice(0, 7) : null;
  if (!from || !to) return { total: 0, covered: 0, uncovered: 0, segments: [], error: '读不到当前或目标版本', cardsVersion };
  if (from === to) return { total: 0, covered: 0, uncovered: 0, segments: [], error: null, cardsVersion };

  const forward = semver.compare(to, from) > 0;
  const edges = snapshot.edges;
  const steps = [];
  let cursor = from;
  const guard = new Set();
  while (cursor !== to) {
    if (guard.has(cursor)) break;
    guard.add(cursor);
    const edge = edges.find((item) => (forward ? item.from === cursor : item.to === cursor));
    if (!edge) break;
    steps.push({
      from: forward ? edge.from : edge.to,
      to: forward ? edge.to : edge.from,
      covered: true,
      cards: Number(edge.cards) || 0,
      status: edge.status ?? null,
      file: edge.file ?? null,
    });
    cursor = forward ? edge.to : edge.from;
    if (steps.length > 40) break;
  }

  const reached = cursor === to;
  const error = reached
    ? null
    : `上游走廊里没有一条完整的 ${from} → ${to} 路径（最高一条边只到 ${snapshot.highestEdge?.to ?? '未知'}）`;
  const covered = steps.length;
  // 走不到目标时，把"缺的那一段"也算进总数——不然"3/3 段都有卡"看起来像全绿
  const total = covered + (reached ? 0 : 1);
  const uncovered = total - covered;
  return {
    total,
    covered,
    uncovered,
    segments: steps,
    reached,
    direction: forward ? 'forward' : 'backward',
    error,
    cardsVersion,
    highest: snapshot.highestEdge?.to ?? null,
    gaps: Array.isArray(snapshot.gaps) ? snapshot.gaps.map(String).slice(0, 8) : [],
  };
}
