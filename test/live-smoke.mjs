/**
 * 本机只读冒烟：不联网、不写盘，只把 state 打出来看事实对不对。
 * 跑法：`node test/live-smoke.mjs`（在工作区根或本包目录都行，cards 路径给了兜底）。
 */

import path from 'node:path';

import { resolvePaths } from '../src/collect.mjs';
import { assembleState } from '../src/state.mjs';

const cardsFile = process.env.US_CARDS_FILE || path.resolve('..', 'tools', 'data', 'dsh-upgrade-skill', 'cards.json');
const paths = resolvePaths();
const state = await assembleState({
  paths,
  fetchImpl: async () => {
    throw new Error('offline（冒烟测试故意不联网）');
  },
  cardsFile,
});

const brief = {
  host: { version: state.host.version, source: state.host.source, error: state.host.error ?? null },
  shell: state.shell ? { version: state.shell.version, name: state.shell.name } : null,
  target: state.target,
  coverage: { total: state.coverage.total, covered: state.coverage.covered, uncovered: state.coverage.uncovered, error: state.coverage.error ?? null },
  summary: state.summary,
  snapshots: state.snapshots,
  plugins: state.plugins.map((plugin) => [plugin.name, plugin.installed, plugin.state, plugin.stateLabel]),
};
console.log(JSON.stringify(brief, null, 1));
