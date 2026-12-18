/* eslint-disable */
/**
 * dsh-upgrade-steward 的**客户端半边**：侧栏一个图标 + 一个 `main` 全屏页。
 *
 * ⚠️ 手写、零构建的 client bundle（不是普通 ES 模块）：
 *   · 浏览器当 `classic script` 直接执行 → 不能有 `import` / `export`；
 *   · 顶部 `window.__ModuleLoader__.load({ id, factory })` 向宿主注册自己，id 必须是包名；
 *   · factory 里的 `require` 走宿主冻结模块表（react / react-dom）；
 *   · 两个 seat 共用一个 id：`sidebar.panellist` 给图标，`main` 给 keyed 全屏页。
 *
 * 数据来自 `POST /dsh-upgrade-steward/state`；「写快照」是唯一会落盘的动作（只写自己的 storages 目录）。
 */

window.__ModuleLoader__.load({
  id: 'dsh-upgrade-steward',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo } = React;
    require('react-dom');

    const PLUGIN_ID = 'dsh-upgrade-steward';
    const STATE_URL = '/dsh-upgrade-steward/state';
    const SNAPSHOT_URL = '/dsh-upgrade-steward/snapshot';
    const EXECUTE_URL = '/dsh-upgrade-steward/execute';
    const OPERATIONS_URL = '/dsh-upgrade-steward/operations';
    const ROLLBACK_URL = '/dsh-upgrade-steward/rollback';
    // 市场通道升级成功后，把"谁升的、从哪升到哪"记进我们自己的日志，回退才有据可依
    const RECORD_URL = '/dsh-upgrade-steward/record';
    // 工作台（官方桌面版）升级三件套
    const WB_PLAN = '/dsh-upgrade-steward/workbench/plan';
    const WB_DOWNLOAD = '/dsh-upgrade-steward/workbench/download';
    const WB_INSTALL = '/dsh-upgrade-steward/workbench/install';
    // 批量升级（逐条跑同一个执行器）
    const BATCH_URL = '/dsh-upgrade-steward/batch';
    // 市场公开更新 API v1（同源 + 带登录 cookie，只有页面里能调）
    const MARKET_CAPS = '/dsh-market/api/v1/capabilities';    // 市场「已安装」页自己用的那两条：同步执行、原地升级、自带回退点、成功后热加载。
    // 公开 API v1 遇到「有 agent 在运行」一律拒绝，而面板本身就跑在会话里 —— 所以走这两条。
    const LEGACY_UPDATE = '/dsh-market/update';
    const LEGACY_UPDATES = '/dsh-market/updates';   // 市场前端自己用的「谁能升、能升到哪一版（eligibleVersion）」接口
    const LEGACY_ROLLBACK = '/dsh-market/rollback';
    // 市场的「快照」：升级前拍一张配置快照，回退时恢复它（市场 UI 的同一套机制）
    const MARKET_SNAPSHOT = '/dsh-market/snapshots';
    const MARKET_RESTORE = '/dsh-market/restore-snapshot';
    const STYLE_ID = 'dsh-upgrade-steward/page.css';
    const NS = 'dsh-upgrade-steward';

    // 「插件信息」卡（学 dsh-context）：插件名/版本、GitHub 仓库、插件设置入口。
    // version 必须与 package.json 一致 —— client-tests 有断言钉住。
    const PLUGIN_INFO = {
      name: 'dsh-upgrade-steward',
      version: '1.1.0',
      github: 'lpf20200901/dsh-upgrade-steward',
      slogan: '升级工作台和插件之前，先把兼容性与回退路查清楚 · 欢迎 Star ⭐',
    };

    /* ------------------------------------------------------------------ 样式 */
    const CSS = [
      '.us-root{--us-bg:var(--dsw-alias-bg-base,#070a12);--us-panel:var(--dsw-alias-bg-layer-1,#0d1220);--us-panel2:var(--dsw-alias-bg-layer-2,#121a2b);--us-border:var(--dsw-alias-border-l2,rgba(120,150,200,.18));--us-text:var(--dsw-alias-label-primary,#e6edf7);--us-muted:var(--dsw-alias-label-secondary,#8ea0bd);--us-cyan:#6ee7ff;--us-green:#34d399;--us-amber:#fbbf24;--us-red:#f87171;--us-slate:#94a3b8;background:var(--us-bg);color:var(--us-text);height:100%;min-height:0;overflow-y:auto;box-sizing:border-box;font-size:13px;line-height:1.55}',
      '.us-wrap{max-width:1120px;margin:0 auto;padding:26px clamp(18px,4vw,40px) 48px;box-sizing:border-box}',
      '.us-head{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap;margin-bottom:18px}',
      '.us-title{font-size:22px;font-weight:600;margin:0;letter-spacing:.5px}',
      '.us-sub{color:var(--us-muted);font-size:12px}',
      '.us-actions{margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.us-btn{border:1px solid var(--us-border);background:var(--us-panel);color:var(--us-text);border-radius:8px;padding:5px 12px;font:inherit;font-size:12px;cursor:pointer}',
      '.us-btn:hover{border-color:var(--us-cyan)}.us-btn[disabled]{opacity:.45;cursor:default}',
      '.us-btn-xs{padding:1px 8px;font-size:11px;border-radius:6px;margin-left:6px}',
      '.us-btn.is-danger{border-color:var(--us-red);color:var(--us-red)}',
      '.us-up{display:inline-flex;align-items:center;gap:2px}',
      '.us-btn-on{border-color:rgba(110,231,255,.55);color:var(--us-cyan)}',
      '.us-card{background:var(--us-panel);border:1px solid var(--us-border);border-radius:14px;margin-bottom:16px;overflow:hidden}',
      '.us-card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:13px 18px;border-bottom:1px solid var(--us-border)}',
      '.us-card-title{font-weight:600;font-size:15px}',
      '.us-chip{border:1px solid var(--us-border);border-radius:999px;padding:1px 9px;font-size:11px;color:var(--us-muted);white-space:nowrap}',
      '.us-mono{font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace)}',
      '.us-tone-ok{color:var(--us-green)}.us-tone-warn{color:var(--us-amber)}.us-tone-bad{color:var(--us-red)}.us-tone-gray{color:var(--us-slate)}',
      '.us-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none;background:currentColor}',
      '.us-body{padding:14px 18px}',
      '.us-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:14px 18px}',
      '@media (max-width:860px){.us-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}',
      '.us-kpi{background:var(--us-panel2);border:1px solid var(--us-border);border-radius:10px;padding:9px 12px;min-width:0}',
      '.us-kpi-label{color:var(--us-muted);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.us-kpi-value{font-size:19px;font-weight:600;font-variant-numeric:tabular-nums;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}',
      '.us-kpi-note{font-size:11px;color:var(--us-muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.us-table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}',
      '.us-table th{color:var(--us-muted);font-weight:500;text-align:left;padding:6px 8px;border-bottom:1px solid var(--us-border);white-space:nowrap}',
      '.us-table td{padding:6px 8px;border-bottom:1px solid rgba(120,150,200,.1);vertical-align:top}',
      '.us-row{cursor:pointer}.us-row:hover td{background:rgba(110,231,255,.04)}',
      '.us-row.is-off td{opacity:.5}',
      '.us-why{color:var(--us-muted);font-size:11px;padding:6px 8px;white-space:normal}',
      '.us-empty{border:1px dashed var(--us-border);border-radius:10px;padding:16px;color:var(--us-muted);font-size:12px}',
      '.us-err{border:1px solid rgba(248,113,113,.35);background:rgba(248,113,113,.08);border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:12px}',
      '.us-warn{border:1px solid rgba(251,191,36,.3);background:rgba(251,191,36,.07);border-radius:10px;padding:8px 12px;margin-bottom:12px;font-size:12px}',
      '.us-foot{padding:10px 18px;border-top:1px solid var(--us-border);color:var(--us-muted);font-size:11px}',
      '.us-loading{padding:60px 20px;text-align:center;color:var(--us-muted)}',
      '.us-tiny{font-size:11px;color:var(--us-muted)}',
      '.us-queue{display:flex;gap:6px;flex-wrap:wrap}',
      '.us-pick{border:1px solid var(--us-border);background:var(--us-panel2);color:var(--us-muted);border-radius:7px;padding:2px 9px;font:inherit;font-size:11px;cursor:pointer}',
      '.us-pick.is-on{color:var(--us-cyan);border-color:rgba(110,231,255,.5);background:rgba(110,231,255,.08)}',
      '.us-seg{display:inline-block;margin-right:6px;font-size:11px;color:var(--us-muted)}',
      '.us-info{margin-top:14px;border:1px solid var(--us-border);border-radius:10px;background:var(--us-panel);padding:9px 11px}',
      '.us-info-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:4px}',
      '.us-info-title{font-weight:600}',
      '.us-info-slogan{color:var(--us-cyan);font-size:12px;text-decoration:none}',
      '.us-info-slogan:hover{text-decoration:underline}',
      '.us-info-row{display:flex;align-items:baseline;gap:10px;padding:2px 0;color:inherit;text-decoration:none;cursor:pointer;background:transparent;border:0;font:inherit;text-align:left}',
      '.us-info-row:hover .us-info-value{text-decoration:underline}',
      '.us-info-label{width:64px;flex:none;color:var(--us-muted)}',
      '.us-info-value{word-break:break-all}',
      '.us-info-btn{width:100%}',
    ].join('\n');

    let styleInjected = false;
    function ensureStyles() {
      if (styleInjected) return;
      styleInjected = true;
      try {
        if (typeof document === 'undefined') return;
        if (document.querySelector('style[data-plugin-css=' + JSON.stringify(STYLE_ID) + ']') !== null) return;
        const tag = document.createElement('style');
        tag.dataset.plugin = PLUGIN_ID;
        tag.dataset.pluginCss = STYLE_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
      } catch (error) {
        /* 样式失败不该拖垮面板 */
      }
    }

    /* ------------------------------------------------------------------ 数据 */
    let cache = { at: 0, target: null, data: null };
    const CACHE_MS = 60 * 1000;

    async function postJson(url, body) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
      const data = await res.json();
      if (!res.ok || data?.ok === false) throw new Error(data?.error || 'HTTP ' + res.status);
      return data;
    }

    /* ------------------------------------------------------------------ 小组件 */
    const TONE = { ok: 'us-tone-ok', upgrade: 'us-tone-warn', blocked: 'us-tone-bad', uncovered: 'us-tone-gray', unknown: 'us-tone-gray' };

    function Dot(props) {
      return h('span', { className: 'us-dot ' + (props.tone || '') });
    }

    function Kpi(props) {
      return h('div', { className: 'us-kpi' }, [
        h('div', { key: 'l', className: 'us-kpi-label' }, props.label),
        h('div', { key: 'v', className: 'us-kpi-value' }, props.value),
        props.note ? h('div', { key: 'n', className: 'us-kpi-note' }, props.note) : null,
      ]);
    }

    /* ------------------------------------------------------------------ 主页面 */
    function pluginInfoCard(onOpen) {
      var repo = 'https://github.com/' + PLUGIN_INFO.github;
      var row = function (key, label, value, href, title) {
        return h('a', {
          key: key, className: 'us-info-row', href: href, target: '_blank', rel: 'noreferrer', title: title || '',
        }, [
          h('span', { key: 'l', className: 'us-info-label' }, label),
          h('span', { key: 'v', className: 'us-info-value' }, value),
        ]);
      };
      return h('div', { key: 'plugininfo', className: 'us-info' }, [
        h('div', { key: 'h', className: 'us-info-head' }, [
          h('span', { key: 't', className: 'us-info-title' }, '插件信息'),
          h('a', { key: 's', className: 'us-info-slogan', href: repo, target: '_blank', rel: 'noreferrer' }, PLUGIN_INFO.slogan),
        ]),
        row('name', '插件', PLUGIN_INFO.name + ' (v' + PLUGIN_INFO.version + ')', repo + '#readme', '到 GitHub 看这个插件'),
        row('gh', 'GitHub', PLUGIN_INFO.github, repo, PLUGIN_INFO.github),
        h('button', {
          key: 'set', type: 'button', className: 'us-info-row us-info-btn',
          onClick: function () { if (typeof onOpen === 'function') onOpen(PLUGIN_INFO.name); },
        }, [
          h('span', { key: 'l', className: 'us-info-label' }, '插件设置'),
          h('span', { key: 'v', className: 'us-info-value' }, '打开插件设置'),
        ]),
      ]);
    }

    function PageInner(props) {
      ensureStyles();
      const t = props && typeof props.t === 'function' ? props.t : (key) => key;
      const [state, setState] = useState(() => (Date.now() - cache.at < CACHE_MS ? cache.data : null));
      const [loading, setLoading] = useState(!state);
      const [error, setError] = useState(null);
      const [target, setTarget] = useState(() => cache.target || '');
      const [busy, setBusy] = useState(false);
      const [openWhy, setOpenWhy] = useState(null);
      const [showAll, setShowAll] = useState(false);
      const [snapMessage, setSnapMessage] = useState(null);
      // v0.2.0 执行器：操作记录 + 行内二次确认（first click 选型，second click 动手）
      const [ops, setOps] = useState(null);
      const [confirmKey, setConfirmKey] = useState(null);
      const [opMessage, setOpMessage] = useState(null);

      const load = useCallback(async (nextTarget, options) => {
        setLoading(true);
        setError(null);
        try {
          const data = await postJson(STATE_URL, { target: nextTarget ?? '', refresh: options && options.refresh === true });
          cache = { at: Date.now(), target: nextTarget ?? '', data };
          setState(data);
        } catch (err) {
          // 升级过程中 profile 正被改写，读一次可能 500 —— 只要之前已经读到过，就别把面板清成错误页
          const message = err && err.message ? err.message : String(err);
          setError((prevState) => prevState);
          if (cache && cache.data) setOpMessage('这次读取没成功：' + message + '（升级可能正在写 profile，稍后点「重新检查」）');
          else setError(message);
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        if (!state) load(target);
      }, [state, load, target]);

      const pick = (version) => {
        setTarget(version);
        load(version);
      };

      const takeSnapshot = async () => {
        setBusy(true);
        setSnapMessage(null);
        try {
          const result = await postJson(SNAPSHOT_URL, {});
          setSnapMessage('已写入快照 ' + (result.snapshotDir || result.name || ''));
          await load(target);
        } catch (err) {
          setSnapMessage('写快照失败：' + (err?.message || String(err)));
        } finally {
          setBusy(false);
        }
      };

      const loadOps = useCallback(async () => {
        try {
          const data = await postJson(OPERATIONS_URL, {});
          setOps(Array.isArray(data.operations) ? data.operations : []);
        } catch (err) {
          setOps(null);
        }
      }, []);

      useEffect(() => { loadOps(); }, [loadOps]);

      // 工作台（官方桌面版）安装包：查 feed → 下载校验 → 启动安装器
      const [wbPlan, setWbPlan] = useState(null);
      const [wbFile, setWbFile] = useState(null);
      const [wbBusy, setWbBusy] = useState(false);
      const [wbMessage, setWbMessage] = useState('');
      const [batchBusy, setBatchBusy] = useState(false);
      const [batchMessage, setBatchMessage] = useState('');

      // 市场通道：有就优先用（内核自带插件管理器，走的是市场自己的原地升级 + 回退点）
      const [market, setMarket] = useState(null);
      const [marketPackages, setMarketPackages] = useState([]);
      const [marketUpdates, setMarketUpdates] = useState({});
      const [marketOps, setMarketOps] = useState([]);
      useEffect(() => {
        let alive = true;
        const read = async () => {
          try {
            const res = await fetch(MARKET_CAPS, { headers: { accept: 'application/json' } });
            if (!res.ok) return;
            const caps = await res.json();
            if (alive) setMarket(caps && caps.features ? caps : null);
          } catch (err) {
            if (alive) setMarket(null);
          }
        };
        read();
        return () => { alive = false; };
      }, []);

      // 市场自己的「谁可以升级」判定（同一个宿主里的真实答案：它认识 npm 来源，我们只认 GitHub 标签）。
      // ⚠️ 0.3.0-rc.3 起市场有「发布等待期」（pnpm 11 的 minimumReleaseAge fresh-release hold）：
      //    latest 可能是还在等待期里的版本，**装不了**；能装的是同一响应里的 eligibleVersion。
      //    所以升级目标一律取 eligibleVersion（没有 eligibleVersion 且 updateAvailable=false 的就是现在升不了）。
      const readMarketUpdates = useCallback(async () => {
        try {
          const res = await fetch(LEGACY_UPDATES, { headers: { accept: 'application/json' } });
          if (!res.ok) return;
          const data = await res.json();
          const updates = data && data.updates && typeof data.updates === 'object' ? data.updates : null;
          if (!updates) return;
          setMarketUpdates(updates);
          const packages = Object.entries(updates)
            .filter(([, entry]) => entry && entry.updateAvailable && (entry.eligibleVersion || entry.latest))
            .map(([name, entry]) => ({ name, latestVersion: entry.eligibleVersion || entry.latest }));
          setMarketPackages(packages);
        } catch (err) {
          setMarketPackages([]);
        }
      }, []);
      useEffect(() => { readMarketUpdates(); }, [readMarketUpdates]);

      // 市场「已安装」页自己走的那条升级通道：原地升级 + 自带回退点 + 成功后热加载。
      // 它与公开 API 的差别只有一个 —— 它认用户确认（confirmAgentsRunning），
      // 而公开 API 遇到「有 agent 在运行」一律拒绝；面板里已经点过二次确认了。
      const takeMarketSnapshot = async (note) => {
        try {
          const res = await fetch(MARKET_SNAPSHOT, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ note })
          });
          const body = await res.json().catch(() => ({}));
          const snapshot = body && body.snapshot;
          return snapshot && snapshot.id ? snapshot.id : null;
        } catch (err) {
          return null;
        }
      };

      const marketUpgrade = async (plugin, targetVersion) => {
        const before = plugin.installed || null;
        // 先拍快照：市场自己的回退点只覆盖它自己的失败路径，用户主动回退得靠这张快照。
        const snapshotId = await takeMarketSnapshot(`升级前：${plugin.name} ${before || '?'} → ${targetVersion || '?'}`);
        // 0.3.0-rc.3 市场有「发布等待期」：只带 name 会被 409 staleTarget（最新版还在等待期，装不了）；
        // 必须带上市场自己算出来的成熟版 eligibleVersion 才放行（它 = 我们界面里显示的升级目标）
        const payload = { name: plugin.name, confirmAgentsRunning: true };
        const mu = marketUpdateOf(plugin.name);
        if (mu && mu.eligibleVersion) payload.eligibleVersion = mu.eligibleVersion;
        const res = await fetch(LEGACY_UPDATE, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload)
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) {
          const reason = body.error || (body.kind ? `市场拒绝：${body.kind}` : `HTTP ${res.status}`);
          return { ok: false, error: reason };
        }
        const rollbackId = typeof body.rollbackId === 'string' ? body.rollbackId : null;
        const hot = !!(body.activation && Object.values(body.activation).some((entry) => entry && entry.hot));
        const installedVersion = targetVersion || (marketById.get(plugin.name) || {}).latestVersion || null;
        // 记进我们自己的日志：市场这条通道不给 operationId，只有我们自己记下来，回退时才知道要从哪退回哪
        let journalId = null;
        try {
          const recorded = await postJson(RECORD_URL, { name: plugin.name, from: before, to: installedVersion });
          journalId = recorded && recorded.ok && recorded.operation ? recorded.operation.id : null;
        } catch (err) {
          journalId = null;
        }
        const record = {
          operationId: 'local-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8),
          packageName: plugin.name,
          state: 'succeeded',
          beforeVersion: before,
          installedVersion,
          startedAt: new Date().toISOString(),
          rollbackId,
          snapshotId,
          journalId,
          // 真回退 = 有我们自己的日志（走宿主包管理器装回旧版）；市场的回退点只覆盖它自己的失败路径
          rollbackAvailable: !!(journalId && before),
          viaLegacy: true
        };
        setMarketOps((prev) => [record, ...prev].slice(0, 20));
        return { ok: true, version: installedVersion, hot, rollbackAvailable: record.rollbackAvailable, snapshotId };
      };

      const runUpgrade = async (plugin) => {
        const key = 'up:' + plugin.name;
        const targetVersion = upgradeTargetOf(plugin);
        if (confirmKey !== key) {
          setConfirmKey(key);
          const mu = marketUpdateOf(plugin.name);
          const heldLatest = mu && mu.heldUpdate && mu.heldUpdate.latest;
          const heldNote = heldLatest ? `（最新 ${heldLatest} 还在等待期，先升到市场认可的成熟版 ${targetVersion}）` : '';
          setOpMessage(market && market.features && market.features.update
            ? `再点一次就通过插件市场升级 ${plugin.name} → ${targetVersion || '市场认可的成熟版'}${heldNote}；会改这个 profile 的 node_modules`
            : `再点一次就真的升级 ${plugin.name} → ${targetVersion}（会改这个 profile 的 node_modules）`);
          return;
        }
        setConfirmKey(null);
        const viaMarket = !!(market && market.features && market.features.update);
        setOpMessage(viaMarket ? '正在通过市场通道升级（原地装 + 留回退点，可能要一两分钟）…' : '正在跑 pnpm…（可能要几分钟，跑完要完全重启 DSH 才生效）');
        setBusy(true);
        try {
          if (viaMarket) {
            const result = await marketUpgrade(plugin, targetVersion);
            setOpMessage(result.ok
              ? `已升级：${plugin.name} → ${result.version || targetVersion}。` + (result.hot ? '已热加载，不用重启。' : '完全重启 DSH 后生效。') + (result.rollbackAvailable ? ' 留了回退点。' : ' 市场没留回退点。')
              : `升级没成功：${result.error}`);
            await Promise.all([load(target, { refresh: true }), loadOps()]);
            readMarketUpdates();
            return;
          }
          const result = await postJson(EXECUTE_URL, { name: plugin.name, to: targetVersion, from: plugin.installed || null, confirm: true });
          setOpMessage(result.ok ? '已升级：' + plugin.name + ' → ' + targetVersion + '。' + (result.restartHint || '') : '升级失败：' + (result.error || '未知错误'));
          await Promise.all([load(target), loadOps()]);
        } catch (err) {
          setOpMessage('升级失败：' + (err?.message || String(err)));
        } finally {
          setBusy(false);
        }
      };

      const marketRollback = async (record) => {
        // 有我们自己记的日志 → 走宿主包管理器，把 `from` 那个版本真装回去（这才叫回退）
        if (record.journalId) {
          const body = await postJson(ROLLBACK_URL, { id: record.journalId, confirm: true });
          if (!body || body.ok !== true) {
            return { ok: false, error: (body && body.error) || '回退没成功' };
          }
          return { ok: true, how: 'package-manager' };
        }
        if (record.rollbackId) {
          const res = await fetch(LEGACY_ROLLBACK, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ rollbackId: record.rollbackId })
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok || body.ok === false) {
            return { ok: false, error: body.error || body.detail || `HTTP ${res.status}` };
          }
          return { ok: true, how: 'rollback' };
        }
        return { ok: false, error: '这次升级没留下回退依据（不知道原来装的是哪版），只能在插件市场里重装旧版' };
      };

      const runRollback = async (record) => {
        const key = 'rb:' + record.id;
        if (confirmKey !== key) {
          setConfirmKey(key);
          setOpMessage(`再点一次就把 ${record.name} 退回 ${record.from}（会改这个 profile 的 node_modules）`);
          return;
        }
        setConfirmKey(null);
        setOpMessage('正在回退…（跑完要完全重启 DSH 才生效）');
        setBusy(true);
        try {
          if (record.market) {
            const result = await marketRollback(record);
            if (result.ok) {
              setMarketOps((prev) => prev.map((item) => (item.operationId === record.id ? Object.assign({}, item, { state: 'rolled-back', rollbackAvailable: false }) : item)));
            }
            setOpMessage(result.ok
              ? (result.how === 'package-manager'
                ? `已回退：${record.name} → ${record.from}（宿主包管理器装的，完全重启 DSH 后生效）`
                : '已回退：' + record.name + ' → ' + record.from)
              : '回退没成功：' + result.error);
            await Promise.all([load(target), loadOps()]);
            return;
          }
          const result = await postJson(ROLLBACK_URL, { id: record.id, confirm: true });
          setOpMessage(result.ok ? '已回退：' + record.name + ' → ' + record.from : '回退失败：' + (result.error || '未知错误'));
          await Promise.all([load(target), loadOps()]);
        } catch (err) {
          setOpMessage('回退失败：' + (err?.message || String(err)));
        } finally {
          setBusy(false);
        }
      };

      const workbenchCheck = async () => {
        setWbBusy(true);
        setWbMessage('正在问官方 feed（只有 stable 通道有安装包）…');
        try {
          const result = await postJson(WB_PLAN, {});
          if (!result || result.ok !== true) {
            setWbMessage('没查成：' + ((result && result.error) || '未知错误'));
            return;
          }
          setWbPlan(result.plan);
          setWbMessage(result.note || '官方 feed 已读到');
        } catch (err) {
          setWbMessage('没查成：' + (err?.message || String(err)));
        } finally {
          setWbBusy(false);
        }
      };

      const workbenchDownload = async () => {
        if (!wbPlan) return;
        if (confirmKey !== 'wb:dl') {
          setConfirmKey('wb:dl');
          setWbMessage(`再点一次就下载官方安装包 ${wbPlan.to}（约 ${Math.round((wbPlan.size || 0) / 1048576)} MB，下完校验 sha512）`);
          return;
        }
        setConfirmKey(null);
        setWbBusy(true);
        setWbMessage('正在下载并校验（几百 MB，可能要几分钟）…');
        try {
          const result = await postJson(WB_DOWNLOAD, { to: wbPlan.to, confirm: true });
          if (!result || result.ok !== true) {
            setWbMessage('下载没成：' + ((result && result.error) || '未知错误'));
            return;
          }
          setWbFile(result.file);
          setWbMessage('安装包已就绪并通过校验：' + result.file);
        } catch (err) {
          setWbMessage('下载没成：' + (err?.message || String(err)));
        } finally {
          setWbBusy(false);
        }
      };

      const workbenchInstall = async () => {
        if (!wbFile) return;
        if (confirmKey !== 'wb:in') {
          setConfirmKey('wb:in');
          setWbMessage('再点一次就启动官方安装器：它会替换掉 DSH，装完要重新打开');
          return;
        }
        setConfirmKey(null);
        setWbBusy(true);
        try {
          const result = await postJson(WB_INSTALL, { file: wbFile, confirm: true });
          setWbMessage(result && result.ok ? result.hint : '启动失败：' + ((result && result.error) || '未知错误'));
        } catch (err) {
          setWbMessage('启动失败：' + (err?.message || String(err)));
        } finally {
          setWbBusy(false);
        }
      };

      const runBatch = async () => {
        if (!batchItems.length) return;
        if (confirmKey !== 'batch') {
          setConfirmKey('batch');
          setBatchMessage(`再点一次就按顺序升级 ${batchItems.length} 个插件（每个都单独留日志；一条失败不影响后面）`);
          return;
        }
        setConfirmKey(null);
        setBatchBusy(true);
        setBatchMessage('批量升级中（逐条执行，可能几分钟）…');
        try {
          const result = await postJson(BATCH_URL, { items: batchItems, confirm: true });
          if (!result) {
            setBatchMessage('批量升级没有返回结果');
            return;
          }
          const failed = (result.results || []).filter((item) => !item.ok);
          setBatchMessage(
            `批量升级：成功 ${result.done ?? 0} / 失败 ${result.failed ?? failed.length}` +
            (failed.length ? '（失败的：' + failed.map((item) => item.name).join('、') + '）' : '') +
            '。装完请完全退出 DSH 再启动。',
          );
          loadOps();
          // 装完立刻重读一遍状态，别让表格停在上一次的版本上（"升级成功但行里还是旧版本"最容易被当成没生效）
          load(state ? state.target : null, { refresh: true });
        } catch (err) {
          setBatchMessage('批量升级没成：' + (err?.message || String(err)));
        } finally {
          setBatchBusy(false);
        }
      };

      // ⚠️ 所有 hook 必须在任何 return 之前调用：早退之后再 useMemo 会让 hook 数量随渲染变化，
      // React 直接抛 #310（"Rendered more hooks than during the previous render"），整个主页面崩掉。
      const host = (state && state.host) || {};
      const versions = (state && state.versions) || { all: [], queue: [] };
      const coverage = (state && state.coverage) || {};
      const summary = (state && state.summary) || {};
      const plugins = state && Array.isArray(state.plugins) ? state.plugins : [];
      const queue = Array.isArray(versions.queue) ? versions.queue : [];
      const marketReady = !!(market && market.features && market.features.update);
      const marketById = new Map((marketPackages || []).map((item) => [item.name, item]));
      const marketUpdateOf = (name) => (marketUpdates && marketUpdates[name]) || null;
      // 只数"装了新版的以外"：市场返回的清单里可能还留着刚升完的那几个，
      // 直接数长度会出现"头说 0 可升、行里却有升级按钮"的自相矛盾。
      const marketUpdatable = (marketPackages || []).filter((item) => {
        const current = (plugins.find((entry) => entry.name === item.name) || {}).installed;
        return !!item.latestVersion && item.latestVersion !== current;
      }).length;
      // 目标版本：市场认识这个插件 → 完全听市场的。updateAvailable 才表示有一个「市场认可、现在装得上」的版本：
      // 有 eligibleVersion 用它（latest 可能还在发布等待期里、会被 409）；没有可装的就是现在升不了。
      // 市场不认识它（或市场通道不在）→ 用我们自己查到的 upgradeTo。
      const upgradeTargetOf = (plugin) => {
        const mu = marketUpdateOf(plugin.name);
        if (mu) return mu.updateAvailable ? (mu.eligibleVersion || mu.latest || null) : null;
        if (marketReady) return null;
        return plugin.upgradeTo || null;
      };
      const fmtUntil = (iso) => {
        const ms = Date.parse(iso);
        if (!Number.isFinite(ms)) return '';
        const left = ms - Date.now();
        if (left <= 0) return '（即将可装）';
        const hours = Math.floor(left / 3600000);
        const mins = Math.ceil((left % 3600000) / 60000);
        return hours > 0 ? `（约 ${hours} 小时 ${mins} 分钟后可装）` : `（约 ${mins} 分钟后可装）`;
      };
      // 等待期里的「最新版」不能装，行里要说清楚为什么这一行现在没有升级按钮
      const heldNoteOf = (plugin) => {
        const mu = marketUpdateOf(plugin.name);
        const held = mu && mu.heldUpdate && mu.heldUpdate.latest;
        if (!held) return '';
        return `最新 ${held} 还在等待期${mu.heldUpdate.until ? fmtUntil(mu.heldUpdate.until) : ''}`;
      };
      // 批量升级的清单：和行里「升级」按钮同一个判据（有目标版本才列）
      const batchItems = plugins
        .filter((plugin) => !!upgradeTargetOf(plugin))
        .map((plugin) => ({ name: plugin.name, from: plugin.installed ?? null, to: upgradeTargetOf(plugin) }));
      const marketRows = (marketOps || []).map((op) => {
        const running = ['queued', 'running', 'accepted', 'pending'].includes(op.state);
        return {
          id: op.operationId || op.id,
          name: op.packageName || op.name || '—',
          from: op.beforeVersion || null,
          to: op.installedVersion || op.targetVersion || null,
          status: op.state === 'succeeded' ? 'done' : running ? 'running' : op.state === 'rolled-back' ? 'rolled-back' : 'failed',
          kind: 'plugin',
          market: true,
          rollbackId: op.rollbackId || null,
          snapshotId: op.snapshotId || null,
          // 只有市场自己给了回退点时才算"能回退"；快照只回退配置，不回退依赖，不能冒充包回退
          rollbackAvailable: !!op.rollbackId,
          startedAt: op.startedAt || op.createdAt || null,
        };
      });
      const allOps = marketRows.concat(Array.isArray(ops) ? ops : []);
      const options = useMemo(() => {
        const list = [];
        const push = (version, label) => {
          if (version && !list.some((item) => item.version === version)) list.push({ version, label });
        };
        push(host.version, '当前');
        push(versions.stable, '最新稳定');
        push(versions.prerelease, '最新预发布');
        if (showAll) for (const version of versions.all || []) push(version, '');
        return list;
      }, [host.version, versions, showAll]);

      if (!state && loading) {
        return h('div', { className: 'us-root' }, h('div', { className: 'us-loading' }, '正在读本机的工作台与插件版本…'));
      }
      if (!state) {
        return h('div', { className: 'us-root' }, h('div', { className: 'us-wrap' }, [
          h('div', { key: 'e', className: 'us-err' }, '读取失败：' + (error || '未知错误')),
          h('button', { key: 'r', className: 'us-btn', onClick: () => load(target) }, '重试'),
        ]));
      }

      const complete = coverage.total > 0 && coverage.uncovered === 0;

      const pluginRow = (plugin) => {
        const tone = TONE[plugin.state] || 'us-tone-gray';
        const open = openWhy === plugin.name;
        const upgradeTarget = upgradeTargetOf(plugin);
        const canUpgrade = !!upgradeTarget && upgradeTarget !== (plugin.installed || null);
        const marketOnly = canUpgrade && !plugin.upgradeTo;
        const rows = [
          h('tr', {
            key: plugin.name,
            className: 'us-row' + (plugin.state === 'blocked' || plugin.state === 'unknown' ? ' is-off' : ''),
            onClick: () => setOpenWhy(open ? null : plugin.name),
          }, [
            h('td', { key: 'n' }, [
              h('div', { key: 'a', className: 'us-mono' }, plugin.name),
              h('div', { key: 'b', className: 'us-tiny' }, plugin.listed || ''),
            ]),
            h('td', { key: 'v', className: 'us-mono' }, plugin.installed || '—'),
            h('td', { key: 'u' }, canUpgrade
              ? h('span', { className: 'us-tone-ok us-up' }, [
                  h('span', { key: 'v', className: 'us-mono' }, upgradeTarget),
                  marketOnly ? h('span', { key: 'src', className: 'us-tiny' }, '市场') : null,
                  h('button', {
                    key: 'go',
                    className: 'us-btn us-btn-xs' + (confirmKey === 'up:' + plugin.name ? ' is-danger' : ''),
                    onClick: (event) => { event.stopPropagation(); runUpgrade(plugin); },
                    disabled: busy,
                  }, confirmKey === 'up:' + plugin.name ? '确认升级' : '升级'),
                ])
              : h('span', { className: 'us-tiny' }, heldNoteOf(plugin) || (plugin.latestVersion && plugin.latestVersion !== plugin.installed ? 'npm ' + plugin.latestVersion + '（不覆盖目标）' : '—'))),
            h('td', { key: 's' }, h('span', { className: 'us-tone-' + (plugin.state === 'ok' ? 'ok' : plugin.state === 'upgrade' ? 'warn' : plugin.state === 'blocked' ? 'bad' : 'gray') },
              [h(Dot, { key: 'd', tone: tone }), plugin.stateLabel || plugin.state])),
          ]),
        ];
        if (open) {
          rows.push(h('tr', { key: plugin.name + '-why' }, h('td', { colSpan: 4, className: 'us-why' }, [
            h('div', { key: 'w' }, '依据：' + (plugin.why || '无')),
            plugin.peers && Object.keys(plugin.peers).length
              ? h('div', { key: 'p', className: 'us-mono us-tiny' }, '声明：' + Object.entries(plugin.peers).map(([k, v]) => k + ' ' + v).join('；'))
              : null,
          ])));
        }
        return rows;
      };

      return h('div', { className: 'us-root' }, h('div', { className: 'us-wrap' }, [
        h('header', { key: 'head', className: 'us-head' }, [
          h('div', { key: 't' }, [
            h('h1', { key: 'a', className: 'us-title' }, t('title')),
            h('div', { key: 'b', className: 'us-sub' }, t('subtitle')),
            h('div', { key: 'c', className: 'us-tiny' }, marketReady
              ? '升级走插件市场自己的接口（原地装 + 装完热加载）；回退走宿主包管理器，按版本装回旧版；两次确认后执行'
              : '升级与回退都走宿主包管理器（拿不到就只做预检，不会硬装）'),
          ]),
          h('div', { key: 'actions', className: 'us-actions' }, [
            h('span', { key: 'gen', className: 'us-tiny' }, '检查于 ' + clockOf(state.generatedAt)),
            h('button', { key: 'r', className: 'us-btn', disabled: loading, onClick: () => load(target, { refresh: true }) }, loading ? '检查中…' : '重新检查'),
            h('button', { key: 's', className: 'us-btn', disabled: busy, onClick: takeSnapshot }, busy ? '写入中…' : '写升级前快照'),
          ]),
        ]),
        error ? h('div', { key: 'err', className: 'us-err' }, '读取失败：' + error) : null,
        snapMessage ? h('div', { key: 'snap', className: 'us-warn' }, snapMessage) : null,
        opMessage ? h('div', { key: 'op', className: 'us-warn' }, opMessage) : null,
        (state.notes || []).map((note, index) => h('div', { key: 'note' + index, className: 'us-warn' }, note)),

        h('section', { key: 'host', className: 'us-card' }, [
          h('div', { key: 'h', className: 'us-card-head' }, [
            h('span', { key: 't', className: 'us-card-title' }, '工作台升级'),
            h('span', { key: 'n', className: 'us-chip' }, host.name || 'DSH 工作台'),
            h('span', { key: 'v', className: 'us-chip us-mono' }, 'v' + (host.version || '未知')),
            state.shell ? h('span', { key: 'sh', className: 'us-chip us-mono' }, '外壳 ' + state.shell.version) : null,
            h('span', { key: 'q', className: 'us-chip' + (queue.length ? ' us-tone-warn' : '') },
              queue.length ? queue.length + ' 个可升级版本' : '已是最新'),
          ]),
          h('div', { key: 'g', className: 'us-grid' }, [
            h(Kpi, { key: 'cur', label: '当前版本', value: host.version || '未知', note: host.source || '' }),
            h(Kpi, { key: 'tgt', label: '目标版本（用于预检）', value: h('span', { className: 'us-mono' }, state.target || '—'), note: state.target === host.version ? '未选择 = 当前版本' : '预检按这个版本算' }),
            h(Kpi, { key: 'st', label: '最新稳定', value: h('span', { className: 'us-mono' }, versions.stable || '—'), note: versions.fetchedAt ? '清单 ' + clockOf(versions.fetchedAt) : '' }),
            h(Kpi, { key: 'pre', label: '最新预发布', value: h('span', { className: 'us-mono' }, versions.prerelease || '—'), note: versions.stale ? '用的是上次缓存' : '' }),
          ]),
          h('div', { key: 'pick', className: 'us-body' }, [
            h('div', { key: 'l', className: 'us-tiny', style: { marginBottom: 6 } }, '选择要预检的目标版本（点一下即重算；不需要安装）'),
            h('div', { key: 'q', className: 'us-queue' }, [
              ...options.map((option) => h('button', {
                key: option.version,
                className: 'us-pick' + (state.target === option.version ? ' is-on' : ''),
                onClick: () => pick(option.version),
              }, option.version + (option.label ? ' · ' + option.label : ''))),
              h('button', { key: 'more', className: 'us-pick' + (showAll ? ' is-on' : ''), onClick: () => setShowAll((value) => !value) }, showAll ? '收起全部' : '全部版本（' + ((versions.all || []).length) + '）'),
            ]),
            versions.error ? h('div', { key: 'e', className: 'us-tiny us-tone-warn', style: { marginTop: 8 } }, '版本清单没拉到：' + versions.error) : null,
          ]),
          h('div', { key: 'wb', className: 'us-body' }, [
            h('div', { key: 'l', className: 'us-tiny', style: { marginBottom: 6 } },
              '官方桌面版升级：只认官方 feed（stable），有安装包的版本才给下载，下完校验 sha512'),
            h('div', { key: 'q', className: 'us-queue' }, [
              h('button', { key: 'c', className: 'us-pick', disabled: wbBusy, onClick: workbenchCheck },
                wbBusy ? '处理中…' : '查官方安装包'),
              wbPlan
                ? h('button', {
                  key: 'd',
                  className: 'us-pick' + (wbFile ? '' : ' is-on'),
                  disabled: wbBusy,
                  onClick: workbenchDownload,
                }, (wbPlan.newer ? '下载 ' : '重装 ') + wbPlan.to)
                : null,
              wbFile
                ? h('button', { key: 'i', className: 'us-pick is-on', disabled: wbBusy, onClick: workbenchInstall }, '启动安装器')
                : null,
            ]),
            wbMessage ? h('div', { key: 'm', className: 'us-tiny', style: { marginTop: 8 } }, wbMessage) : null,
          ]),
          h('div', { key: 'cov', className: 'us-foot' }, coverage.total === 0
            ? '目标版本 = 当前版本，没有要跳的段。选一个更高的版本再预检。'
            : '当前 → 目标 共 ' + coverage.total + ' 段：有上游版本卡 ' + coverage.covered + ' 段、无卡 ' + coverage.uncovered + ' 段。' +
              (complete ? '' : '无卡的段没有已知问题记录（不是已验证安全）。')),
        ]),

        h('section', { key: 'plugins', className: 'us-card' }, [
          h('div', { key: 'h', className: 'us-card-head' }, [
            h('span', { key: 't', className: 'us-card-title' }, '已安装插件（' + (summary.total || 0) + '）'),
            h('span', { key: 'ok', className: 'us-chip us-tone-ok' }, '可用 ' + (summary.ok || 0)),
            h('span', { key: 'up', className: 'us-chip us-tone-warn' }, '需升级 ' + (summary.upgrade || 0)),
            marketUpdatable > 0 || marketReady
              ? h('span', { key: 'mk', className: 'us-chip us-tone-ok' }, '市场可升级 ' + marketUpdatable)
              : null,
            h('span', { key: 'bl', className: 'us-chip us-tone-bad' }, '无解 ' + (summary.blocked || 0)),
            h('span', { key: 'un', className: 'us-chip us-tone-gray' }, '未覆盖 ' + (summary.uncovered || 0)),
            batchItems.length > 0
              ? h('button', {
                key: 'all',
                className: 'us-pick',
                disabled: batchBusy,
                onClick: runBatch,
              }, batchBusy ? '批量升级中…' : '全部升级（' + batchItems.length + '）')
              : null,
          ]),
          plugins.length === 0
            ? h('div', { key: 'e', className: 'us-empty', style: { margin: 18 } }, '这个 profile 里没有第三方插件。')
            : h('div', { key: 'tbl' }, h('table', { className: 'us-table' }, [
                h('thead', { key: 'th' }, h('tr', null, [
                  h('th', { key: 'a' }, '插件'), h('th', { key: 'b' }, '当前版本'), h('th', { key: 'c' }, '可升级版本'), h('th', { key: 'd' }, '在目标版本上'),
                ])),
                h('tbody', { key: 'tb' }, plugins.map((plugin) => pluginRow(plugin)).flat()),
              ])),
          state.consequence ? h('div', { key: 'cons', className: 'us-foot' }, '不兼容的后果：' + state.consequence.text) : null,
          batchMessage ? h('div', { key: 'bm', className: 'us-foot us-tone-warn' }, batchMessage) : null,
        ]),

        h('section', { key: 'ops', className: 'us-card' }, [
          h('div', { key: 'h', className: 'us-card-head' }, [
            h('span', { key: 't', className: 'us-card-title' }, '操作记录'),
            h('span', { key: 'n', className: 'us-chip' }, allOps.length + ' 条'),
            h('span', { key: 'hint', className: 'us-tiny' }, marketReady ? '市场通道的这条记录只活在这次页面会话里；真正的升级日志在市场自己的日志里' : '每次升级/回退都先写日志再动手；装完要完全重启 DSH 才生效'),
          ]),
          allOps.length === 0
            ? h('div', { key: 'e', className: 'us-empty', style: { margin: 18 } }, '还没有执行过升级或回退。')
            : h('div', { key: 'tbl' }, h('table', { className: 'us-table' }, [
                h('thead', { key: 'th' }, h('tr', null, [
                  h('th', { key: 'a' }, '时间'), h('th', { key: 'b' }, '插件'), h('th', { key: 'c' }, '版本变化'), h('th', { key: 'd' }, '结果'), h('th', { key: 'e' }, ''),
                ])),
                h('tbody', { key: 'tb' }, allOps.map((record) => h('tr', { key: record.id, className: 'us-row' }, [
                  h('td', { key: 't', className: 'us-tiny' }, clockOf(record.startedAt) + (typeof record.startedAt === 'string' ? ' · ' + record.startedAt.slice(5, 10) : '')),
                  h('td', { key: 'n', className: 'us-mono' }, record.name || '—'),
                  h('td', { key: 'v', className: 'us-mono us-tiny' }, (record.from || '?') + ' → ' + (record.to || '?')),
                  h('td', { key: 's' }, h('span', { className: 'us-tone-' + (record.status === 'done' ? 'ok' : record.status === 'running' ? 'warn' : record.status === 'rolled-back' ? 'warn' : 'bad') },
                    record.status === 'done' ? '成功' : record.status === 'running' ? '进行中' : record.status === 'rolled-back' ? '已回退' : '失败')),
                  h('td', { key: 'a' }, record.status === 'done' && record.kind === 'plugin' && record.from
                    ? h('button', {
                        key: 'rb',
                        className: 'us-btn us-btn-xs' + (confirmKey === 'rb:' + record.id ? ' is-danger' : ''),
                        disabled: busy,
                        onClick: () => runRollback(record),
                      }, confirmKey === 'rb:' + record.id ? '确认回退' : '回退')
                    : null),
                ]))),
              ])),
        ]),

        h('div', { key: 'snap', className: 'us-tiny', style: { marginTop: 4 } },
          '本机快照 ' + (state.snapshots?.count || 0) + ' 份' + (state.snapshots?.last?.at ? '，最近一次 ' + clockOf(state.snapshots.last.at) : '') +
          '。预检只读；插件升级会真的改这个 profile（每次都给二次确认，且留操作记录可回退）。'),
        pluginInfoCard(props && props.openSettings),
      ]));
    }

    function clockOf(iso) {
      if (!iso) return '';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '';
      const pad = (n) => String(n).padStart(2, '0');
      return pad(date.getHours()) + ':' + pad(date.getMinutes());
    }

    function Icon(props) {
      const size = typeof props?.size === 'number' ? props.size : 18;
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' }, [
        h('path', { key: 'a', d: 'M12 4v10', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('path', { key: 'b', d: 'M8 11l4 4 4-4', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { key: 'c', d: 'M5 19h14', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
      ]);
    }

    /* ------------------------------------------------------------------ 注册 */
    const DICT = {
      zh: {
        title: '升级管家',
        subtitle: '工作台与已装插件的升级预检 · 只读判定，插件升级可执行、可回退',
      },
      en: {
        title: 'Upgrade Steward',
        subtitle: 'Preflight for the workbench and installed plugins · local facts only (no install, no upgrade)',
      },
    };

    function apply(ctx) {
      if (!ctx) return;
      try {
        if (typeof ctx.locale === 'object' && typeof ctx.locale.register === 'function') {
          ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-upgrade-steward: dictionaries');
        }
      } catch (error) {
        /* 字典失败不拖垮页面 */
      }
      const t = (() => {
        try {
          return typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : (key) => key;
        } catch (error) {
          return (key) => key;
        }
      })();

      const openSettings = (name) => {
        try {
          const nav = typeof ctx.get === 'function' ? ctx.get('pluginNavigation') : null;
          if (nav && typeof nav.openBundle === 'function') { nav.openBundle(name); return true; }
        } catch (error) { /* 门面不给这个服务时静默 */ }
        return false;
      };
      const Page = (props) => h(PageInner, Object.assign({}, props, { t, openSettings }));
      const slot = (name, register) => {
        if (!ctx.slots || typeof ctx.slots.inject !== 'function') return;
        ctx.slots.inject(name, register);
      };

      slot('main', () => ctx.slots.register({ name: 'main', key: PLUGIN_ID, locale: NS }, Page));
      slot('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id: PLUGIN_ID, order: 22, label: () => t('title'), locale: NS },
        (props) => h(Icon, { size: typeof props?.size === 'number' ? props.size : undefined }),
      ));
    }

    module.exports = {
      name: PLUGIN_ID,
      inject: ['slots', 'locale'],
      apply,
    };
    return module.exports;
  },
});
