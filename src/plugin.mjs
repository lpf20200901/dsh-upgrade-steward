/**
 * 升级管家 · 宿主半边（v0.1.0：只读）
 *
 * 只做四件事：读配置 → 解析本机路径 → 注册两条路由 → 建状态目录。
 * 判定在 `compat.mjs`（逐字照抄内核）、组装在 `state.mjs`（纯逻辑，可单测）。
 *
 * 为什么不做"自动检查更新"定时器：预检的答案只在"人打算升级"那一刻才有意义，
 * 每天定时算一遍只是白烧网络与 CPU。面板打开时算、人点刷新时重算。
 */

import path from 'node:path';
import { existsSync } from 'node:fs';

import z from '@deepseek-ai/schemastery';

import { ensureDir, resolvePaths } from './collect.mjs';
import { registerRoutes } from './api.mjs';

export const name = 'upgrade-steward';

export const Config = z.object({
  /** 上游版本卡快照（`cards.json`）。留空 = 按下面的候选顺序找一个。 */
  cardsFile: z.string().default(''),
  /** 网络请求超时（毫秒）。 */
  requestTimeoutMs: z.number().default(15000),
  enabled: z.boolean().default(true),
});

/**
 * 上游卡快照的候选路径：配置 → 本插件状态目录 → 当前工作区的 tools 目录。
 * 找不到就是"没有卡"，面板显示 uncovered —— 不编造覆盖率。
 */
function resolveCardsFile(settings, paths) {
  const configured = typeof settings.cardsFile === 'string' ? settings.cardsFile.trim() : '';
  if (configured) return configured.replace(/^~/, paths.home);
  return [
    path.join(paths.stateDir, 'cards.json'),
    path.join(process.cwd(), 'tools', 'data', 'dsh-upgrade-skill', 'cards.json'),
  ].find((candidate) => existsSync(candidate)) ?? null;
}

export function apply(ctx, config = {}) {
  // 启动期纪律：apply 里**任何**异常都会让 loader 认为这条 entry 挂了，最坏会拖住整个 profile 的启动。
  // 所以整段兜底：插件宁可少一条路由，也不能把人挡在门外。
  try {
    applyInner(ctx, config);
  } catch (error) {
    try {
      ctx?.logger?.warn?.('upgrade-steward: 启用失败（已兜底，不影响启动）%o', error);
    } catch {
      /* 连 logger 都拿不到就算了 */
    }
  }
}

function applyInner(ctx, config) {
  const settings = config && typeof config === 'object' ? config : {};
  if (settings.enabled === false) return;

  const paths = resolvePaths();
  const timeoutMs = Number.isFinite(settings.requestTimeoutMs) ? settings.requestTimeoutMs : 15000;
  const cardsFile = resolveCardsFile(settings, paths);
  ensureDir(paths.stateDir);

  const options = {
    paths,
    config: {
      cardsFile,
      requestTimeoutMs: timeoutMs,
      // 执行器默认开；要"纯只读"就在 profile 的行配置里写 enableExecute: false
      enableExecute: settings.enableExecute !== false,
    },
    ctx,
  };

  const bindEffect = () => (typeof ctx.effect === 'function' ? ctx.effect.bind(ctx) : undefined);
  let injectFn = null;
  try {
    if (typeof ctx.inject === 'function') injectFn = ctx.inject.bind(ctx);
  } catch (error) {
    ctx.logger?.debug?.('upgrade-steward: 读不到 ctx.inject %o', error);
  }

  let declared = false;
  if (injectFn) {
    try {
      injectFn(['webServer'], (forkCtx) => {
        registerRoutes(forkCtx.webServer, options, forkCtx?.effect?.bind(forkCtx) ?? bindEffect());
      });
      declared = true;
    } catch (error) {
      ctx.logger?.debug?.('upgrade-steward: 声明 webServer 依赖失败 %o', error);
    }
  }
  if (!declared) {
    let webServer = null;
    try {
      webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : null;
    } catch (error) {
      ctx.logger?.debug?.('upgrade-steward: 取 webServer 抛错 %o', error);
    }
    if (webServer) registerRoutes(webServer, options, bindEffect());
    else ctx.logger?.debug?.('upgrade-steward: 现在拿不到 webServer，跳过面板路由');
  }
}
