(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TopbarEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PRIORITY = Object.freeze({
    CRASH_OR_OFFLINE: 10,  // 执行器崩溃 / 云端断连
    SCREEN_ALERT: 20,      // 画面卡死 / 等待确认
    FAIL: 30,              // 任意活动 FAIL
    BLOCKED_UNMEASURED: 40 // 阻断级 UNMEASURED（不含主动停用）
  });

  var MIN_DEBOUNCE_MS = 5000;
  var MAX_DEBOUNCE_MS = 10000;
  var DEFAULT_DEBOUNCE_MS = 6000;

  function clampDebounce(ms) {
    var n = Number(ms);
    if (!Number.isFinite(n)) return DEFAULT_DEBOUNCE_MS;
    return Math.max(MIN_DEBOUNCE_MS, Math.min(MAX_DEBOUNCE_MS, Math.round(n)));
  }

  function isDisabledRootCause(rc) {
    if (!rc || typeof rc !== 'object') return false;
    return rc.kind === 'disabled' ||
      rc.code === 'member_disabled' ||
      rc.code === 'provider_disabled' ||
      rc.isFault === false;
  }

  function fingerprintOf(item) {
    if (item && item.fingerprint) return String(item.fingerprint);
    return String((item && item.id) || 'unknown');
  }

  /** 按故障指纹聚合同类异常，合并 count 与 affectedIds，保留最高优先级 */
  function aggregateByFingerprint(rawItems) {
    var byFp = new Map();
    for (var i = 0; i < rawItems.length; i++) {
      var it = rawItems[i];
      if (!it) continue;
      var fp = fingerprintOf(it);
      var origId = String(it.id || fp);
      if (!byFp.has(fp)) {
        var initAlerts = it.alertId ? [String(it.alertId)] : [];
        var entry = Object.assign({}, it, {
          id: fp,
          fingerprint: fp,
          count: 1,
          affectedIds: [origId],
          alertIds: initAlerts,
          alertId: initAlerts[0] || ''
        });
        byFp.set(fp, entry);
      } else {
        var cur = byFp.get(fp);
        cur.count += 1;
        if (cur.affectedIds.indexOf(origId) < 0) cur.affectedIds.push(origId);
        if (it.alertId) {
          var aid = String(it.alertId);
          if (!Array.isArray(cur.alertIds)) cur.alertIds = cur.alertId ? [String(cur.alertId)] : [];
          if (cur.alertIds.indexOf(aid) < 0) cur.alertIds.push(aid);
          cur.alertId = cur.alertIds[0] || '';
        }
        if (it.priority < cur.priority) {
          cur.priority = it.priority;
          cur.gate = it.gate;
          cur.title = it.title;
          cur.detail = it.detail;
          cur.locatePage = it.locatePage;
          cur.retryAction = it.retryAction;
        }
      }
    }
    var out = [];
    byFp.forEach(function (v) { out.push(v); });
    out.sort(function (a, b) {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return String(a.fingerprint).localeCompare(String(b.fingerprint));
    });
    return out;
  }

  function createTopbarExceptionEngine(opts) {
    var o = opts || {};
    var debounceMs = clampDebounce(o.debounceMs);
    var onFlush = typeof o.onFlush === 'function' ? o.onFlush : null;
    var setTimerFn = typeof o.setTimer === 'function' ? o.setTimer : setTimeout;
    var clearTimerFn = typeof o.clearTimer === 'function' ? o.clearTimer : clearTimeout;

    var dismissed = new Map(); // fingerprint -> expireAt (Infinity or timestamp)
    var lastCommitAt = 0;
    var lastSnapshot = null;
    var lastAggregated = [];
    var pendingInput = null;
    var pendingSnapshot = null;
    var pendingTimer = null;
    var nextFlushAt = 0;

    function cancelPendingTimer() {
      if (pendingTimer !== null) {
        try { clearTimerFn(pendingTimer); } catch (e) { /* ignore */ }
        pendingTimer = null;
      }
    }

    function isDismissed(fp, now) {
      if (!dismissed.has(fp)) return false;
      var exp = dismissed.get(fp);
      if (exp !== Infinity && now >= exp) {
        dismissed.delete(fp);
        return false;
      }
      return true;
    }

    function dismiss(idOrFp, now, ttlMs) {
      var k = String(idOrFp || '').trim();
      if (!k) return false;
      var t = Number(now) || Date.now();
      var exp = (Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0)
        ? t + Number(ttlMs)
        : Infinity;
      // 若传入的是聚合前的子 ID，也映射到对应 fingerprint，确保恢复后统一解除
      var mapped = k;
      for (var i = 0; i < lastAggregated.length; i++) {
        var entry = lastAggregated[i];
        if (entry.fingerprint === k || (Array.isArray(entry.affectedIds) && entry.affectedIds.indexOf(k) >= 0)) {
          mapped = entry.fingerprint;
          break;
        }
      }
      dismissed.set(mapped, exp);
      return true;
    }

    function clearDismissed() {
      dismissed.clear();
    }

    function dismissedIds(now) {
      var t = Number(now) || Date.now();
      var out = [];
      dismissed.forEach(function (exp, k) {
        if (exp !== Infinity && t >= exp) dismissed.delete(k);
        else out.push(k);
      });
      return out;
    }

    /** 故障恢复后自动解除已忽略的 fingerprint；云端信号缺失/未查询时不误判为恢复 */
    function pruneRecoveredDismissals(aggregated, observed) {
      if (!dismissed.size) return;
      var obs = observed || {};
      var active = new Set();
      for (var i = 0; i < aggregated.length; i++) active.add(aggregated[i].fingerprint);
      dismissed.forEach(function (_exp, fp) {
        if (active.has(fp)) return;
        if (fp === 'cloud:offline' && !obs.cloudHealth) return;
        if (fp.indexOf('cloud:alert:') === 0 && !obs.cloudAlerts) return;
        dismissed.delete(fp);
      });
    }

    /** 拆分收集本地执行器信号与云端信号，并生成异常优先列表 */
    function collectSignals(input) {
      var d = input || {};
      var ex = d.executor || null;
      var cc = d.cloudConfig || null;
      var cs = d.cloudStatus || null;
      var providers = Array.isArray(d.providers) ? d.providers : [];
      var members = Array.isArray(d.members) ? d.members : [];
      var items = [];

      // 1) 本地执行器独立信号
      var localSignal = {
        tone: 'gray',
        label: '本地执行器：未启动',
        gate: 'UNMEASURED'
      };
      if (ex && ex.state === 'crashed') {
        localSignal = { tone: 'red', label: '本地执行器：已崩溃', gate: 'FAIL' };
        items.push({
          id: 'local:executor-crashed',
          fingerprint: 'local-executor:crashed',
          source: 'local-executor',
          priority: PRIORITY.CRASH_OR_OFFLINE,
          gate: 'FAIL',
          title: '本地执行器异常退出',
          detail: String(ex.lastError || '进程已退出，需检查日志后重启'),
          locatePage: 'settings',
          retryAction: 'executor-start',
          dismissible: true
        });
      } else if (ex && ex.state === 'reconnecting') {
        localSignal = { tone: 'amber', label: '本地执行器：重连中', gate: 'UNMEASURED' };
        items.push({
          id: 'local:executor-reconnecting',
          fingerprint: 'local-executor:reconnecting',
          source: 'local-executor',
          priority: PRIORITY.BLOCKED_UNMEASURED,
          gate: 'UNMEASURED',
          title: '本地执行器正在退避重连',
          detail: String(ex.lastError || ('第 ' + (ex.reconnectAttempt || 1) + ' 次重连')),
          locatePage: 'settings',
          retryAction: 'executor-start',
          dismissible: true
        });
      } else if (ex && ex.running) {
        localSignal = { tone: 'green', label: '本地执行器：运行中', gate: 'PASS' };
      } else if (cc && cc.autoClaim) {
        localSignal = { tone: 'amber', label: '本地执行器：待拉起', gate: 'UNMEASURED' };
      }

      // 2) 云端独立信号
      var cloudSignal = {
        tone: 'yellow',
        label: '云端：UNMEASURED',
        gate: 'UNMEASURED'
      };
      var cloudConfigured = Boolean(cc && cc.serverUrl && (cc.adminTokenConfigured || cc.executorTokenConfigured));
      if (cs && cs.health && cs.health.ok === true) {
        cloudSignal = { tone: 'green', label: '云端：在线', gate: 'PASS' };
      } else if (cs && cs.health && cs.health.ok === false && cs.health.error) {
        cloudSignal = { tone: 'red', label: '云端：断连', gate: 'FAIL' };
        items.push({
          id: 'cloud:offline',
          fingerprint: 'cloud:offline',
          source: 'cloud',
          priority: PRIORITY.CRASH_OR_OFFLINE,
          gate: 'FAIL',
          title: '云端队列断连',
          detail: String(cs.health.error || '无法连接云端健康检查'),
          locatePage: 'cloud',
          retryAction: 'cloud-refresh',
          dismissible: true
        });
      } else if (!cloudConfigured && cc) {
        cloudSignal = { tone: 'gray', label: '云端：未配置', gate: 'UNMEASURED' };
      } else {
        cloudSignal = { tone: 'yellow', label: '云端：UNMEASURED（未查询）', gate: 'UNMEASURED' };
      }

      // 3) 画面卡死 / 等待确认 / 其他云端告警（按 kind + workspace 生成故障指纹聚合）
      var alerts = (cs && cs.alerts && Array.isArray(cs.alerts.items)) ? cs.alerts.items : [];
      for (var i = 0; i < alerts.length; i++) {
        var a = alerts[i];
        if (!a || !a.id) continue;
        var isScreen = a.kind === 'screen_stalled' || a.kind === 'screen_waiting_confirm';
        var aKind = a.kind || 'generic';
        var aWs = a.workspace || 'shared';
        items.push({
          id: 'alert:' + a.id,
          alertId: a.id,
          fingerprint: 'cloud:alert:' + aKind + ':' + aWs,
          source: 'cloud',
          priority: isScreen ? PRIORITY.SCREEN_ALERT : PRIORITY.FAIL,
          gate: 'FAIL',
          title: a.kind === 'screen_stalled'
            ? '画面疑似卡死'
            : (a.kind === 'screen_waiting_confirm' ? '画面等待人工确认' : ('云端告警：' + aKind)),
          detail: String(a.message || a.taskId || a.id),
          locatePage: isScreen ? 'screen' : 'alerts',
          retryAction: 'cloud-refresh',
          dismissible: true
        });
      }

      // 4) 模型通道三维根因 FAIL 或阻断级 UNMEASURED（主动停用 ≠ 故障）
      for (var p = 0; p < providers.length; p++) {
        var card = providers[p];
        if (!card || card.enabled === false || !card.statusDimensions || !card.statusDimensions.rootCause) continue;
        var rc = card.statusDimensions.rootCause;
        if (isDisabledRootCause(rc) && rc.gate !== 'FAIL') continue;
        if (rc.gate === 'FAIL') {
          items.push({
            id: 'provider:' + card.id + ':' + rc.code,
            fingerprint: 'model:' + card.id + ':' + rc.code,
            source: 'model',
            priority: PRIORITY.FAIL,
            gate: 'FAIL',
            title: '模型通道异常：' + (card.name || card.id),
            detail: String(rc.reason || rc.label || 'FAIL'),
            locatePage: 'models',
            retryAction: 'models-probe',
            dismissible: true
          });
        } else if (card.statusDimensions.config && card.statusDimensions.config.blockedBy === '' && rc.dimension === 'config') {
          items.push({
            id: 'provider:' + card.id + ':' + rc.code,
            fingerprint: 'model:' + card.id + ':' + rc.code,
            source: 'model',
            priority: PRIORITY.BLOCKED_UNMEASURED,
            gate: 'UNMEASURED',
            title: '模型配置未就绪：' + (card.name || card.id),
            detail: String(rc.reason || rc.label || 'UNMEASURED'),
            locatePage: 'models',
            retryAction: 'models-probe',
            dismissible: true
          });
        }
      }

      // 5) 成员三维根因 FAIL（主动停用 ≠ 故障）
      for (var m = 0; m < members.length; m++) {
        var mem = members[m];
        if (!mem || mem.enabled === false || !mem.statusDimensions || !mem.statusDimensions.rootCause) continue;
        var mrc = mem.statusDimensions.rootCause;
        if (isDisabledRootCause(mrc) && mrc.gate !== 'FAIL') continue;
        if (mrc.gate === 'FAIL') {
          var mid = mem.memberId || mem.name;
          items.push({
            id: 'member:' + mid + ':' + mrc.code,
            fingerprint: 'member:' + mid + ':' + mrc.code,
            source: 'member',
            priority: PRIORITY.FAIL,
            gate: 'FAIL',
            title: '成员异常：' + (mem.displayName || mem.name),
            detail: String(mrc.reason || mrc.label || 'FAIL'),
            locatePage: 'members',
            retryAction: 'probe-all',
            dismissible: true
          });
        }
      }

      var aggregated = aggregateByFingerprint(items);
      var observed = {
        cloudHealth: Boolean(cs && cs.health && typeof cs.health.ok === 'boolean'),
        cloudAlerts: Boolean(cs && cs.alerts && Array.isArray(cs.alerts.items))
      };
      return { localSignal: localSignal, cloudSignal: cloudSignal, rawItems: items, items: aggregated, observed: observed };
    }

    function buildSnapshot(collected, now) {
      var aggregated = collected.items;
      var visible = aggregated.filter(function (it) { return !isDismissed(it.fingerprint, now); });
      return {
        mode: visible.length > 0 ? 'alert' : 'healthy',
        localSignal: collected.localSignal,
        cloudSignal: collected.cloudSignal,
        topItem: visible[0] || null,
        extraCount: Math.max(0, visible.length - 1),
        totalCount: visible.length,
        items: visible,
        summaryText: visible.length > 0
          ? (visible[0].title + (visible[0].count > 1 ? (' ×' + visible[0].count) : '') + (visible.length > 1 ? (' +' + (visible.length - 1) + ' 项') : ''))
          : '健康 · 无异常',
        debounced: false,
        evaluatedAt: now
      };
    }

    function commit(collected, snap, now) {
      cancelPendingTimer();
      pendingInput = null;
      pendingSnapshot = null;
      nextFlushAt = 0;
      lastAggregated = collected.items;
      pruneRecoveredDismissals(collected.items, collected.observed);
      // 清除恢复项后如无变化直接提交
      lastCommitAt = now;
      lastSnapshot = snap;
      return snap;
    }

    function flushPending(now, force) {
      if (!pendingSnapshot) return null;
      var t = Number(now) || Date.now();
      if (!force && t < nextFlushAt) return null;
      var inp = pendingInput;
      var collected = inp ? collectSignals(inp) : { items: lastAggregated, observed: {} };
      pruneRecoveredDismissals(collected.items, collected.observed);
      var snap = inp ? buildSnapshot(collected, t) : Object.assign({}, pendingSnapshot, { debounced: false, evaluatedAt: t });
      var committed = commit(collected, snap, t);
      if (onFlush) {
        try { onFlush(committed); } catch (e) { /* ignore */ }
      }
      return committed;
    }

    /**
     * 计算顶栏展示快照；防抖 6s（5–10s），支持 trailing-edge 落稳刷新；
     * forceImmediate=true 或高优异常升级时立即提交。
     */
    function evaluate(input, evalOpts) {
      var eo = evalOpts || {};
      var now = Number(eo.now) || Date.now();
      var force = eo.forceImmediate === true;

      var collected = collectSignals(input);
      var nextSnap = buildSnapshot(collected, now);

      var escalated = Boolean(
        lastSnapshot &&
        nextSnap.topItem &&
        (!lastSnapshot.topItem || nextSnap.topItem.priority < lastSnapshot.topItem.priority)
      );
      if (!lastSnapshot || force || escalated || (now - lastCommitAt) >= debounceMs) {
        return commit(collected, nextSnap, now);
      }

      // 防抖窗口内暂存最新快照并调度 trailing-edge 刷新
      pendingInput = input;
      pendingSnapshot = nextSnap;
      nextFlushAt = lastCommitAt + debounceMs;
      if (onFlush) {
        cancelPendingTimer();
        var waitMs = Math.max(0, nextFlushAt - now);
        pendingTimer = setTimerFn(function () {
          pendingTimer = null;
          flushPending(Date.now(), true);
        }, waitMs);
        if (pendingTimer && typeof pendingTimer.unref === 'function') pendingTimer.unref();
      }
      return Object.assign({}, lastSnapshot, { debounced: true, pendingFlushAt: nextFlushAt });
    }

    function hasPending() {
      return pendingSnapshot !== null;
    }

    function dispose() {
      cancelPendingTimer();
      pendingInput = null;
      pendingSnapshot = null;
    }

    return {
      PRIORITY: PRIORITY,
      debounceMs: debounceMs,
      collectSignals: collectSignals,
      evaluate: evaluate,
      flushPending: flushPending,
      hasPending: hasPending,
      dispose: dispose,
      dismiss: dismiss,
      clearDismissed: clearDismissed,
      dismissedIds: dismissedIds
    };
  }

  return {
    PRIORITY: PRIORITY,
    MIN_DEBOUNCE_MS: MIN_DEBOUNCE_MS,
    MAX_DEBOUNCE_MS: MAX_DEBOUNCE_MS,
    DEFAULT_DEBOUNCE_MS: DEFAULT_DEBOUNCE_MS,
    clampDebounce: clampDebounce,
    aggregateByFingerprint: aggregateByFingerprint,
    createTopbarExceptionEngine: createTopbarExceptionEngine
  };
});
