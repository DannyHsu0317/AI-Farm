(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TopbarEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PRIORITY = Object.freeze({
    CRASH_OR_OFFLINE: 10, // 执行器崩溃 / 云端断连
    SCREEN_ALERT: 20,     // 画面卡死 / 等待确认
    FAIL: 30,             // 任意 FAIL
    BLOCKED_UNMEASURED: 40 // 阻断级 UNMEASURED
  });

  var MIN_DEBOUNCE_MS = 5000;
  var MAX_DEBOUNCE_MS = 10000;
  var DEFAULT_DEBOUNCE_MS = 6000;

  function clampDebounce(ms) {
    var n = Number(ms);
    if (!Number.isFinite(n)) return DEFAULT_DEBOUNCE_MS;
    return Math.max(MIN_DEBOUNCE_MS, Math.min(MAX_DEBOUNCE_MS, Math.round(n)));
  }

  function createTopbarExceptionEngine(opts) {
    var o = opts || {};
    var debounceMs = clampDebounce(o.debounceMs);
    var dismissed = new Map(); // id -> expireAt (Infinity or timestamp)
    var lastCommitAt = 0;
    var lastSnapshot = null;

    function isDismissed(id, now) {
      if (!dismissed.has(id)) return false;
      var exp = dismissed.get(id);
      if (exp !== Infinity && now >= exp) {
        dismissed.delete(id);
        return false;
      }
      return true;
    }

    function dismiss(id, now, ttlMs) {
      var k = String(id || '').trim();
      if (!k) return false;
      var t = Number(now) || Date.now();
      var exp = (Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0)
        ? t + Number(ttlMs)
        : Infinity;
      dismissed.set(k, exp);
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

      // 3) 画面卡死 / 等待确认 / 其他云端告警
      var alerts = (cs && cs.alerts && Array.isArray(cs.alerts.items)) ? cs.alerts.items : [];
      for (var i = 0; i < alerts.length; i++) {
        var a = alerts[i];
        if (!a || !a.id) continue;
        var isScreen = a.kind === 'screen_stalled' || a.kind === 'screen_waiting_confirm';
        items.push({
          id: 'alert:' + a.id,
          alertId: a.id,
          source: 'cloud',
          priority: isScreen ? PRIORITY.SCREEN_ALERT : PRIORITY.FAIL,
          gate: isScreen ? 'FAIL' : 'FAIL',
          title: a.kind === 'screen_stalled'
            ? '画面疑似卡死'
            : (a.kind === 'screen_waiting_confirm' ? '画面等待人工确认' : ('云端告警：' + (a.kind || a.id))),
          detail: String(a.message || a.taskId || a.id),
          locatePage: isScreen ? 'screen' : 'alerts',
          retryAction: 'cloud-refresh',
          dismissible: true
        });
      }

      // 4) 模型通道三维根因 FAIL 或阻断级 UNMEASURED
      for (var p = 0; p < providers.length; p++) {
        var card = providers[p];
        if (!card || !card.statusDimensions || !card.statusDimensions.rootCause) continue;
        var rc = card.statusDimensions.rootCause;
        if (rc.gate === 'FAIL') {
          items.push({
            id: 'provider:' + card.id + ':' + rc.code,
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

      // 5) 成员三维根因 FAIL
      for (var m = 0; m < members.length; m++) {
        var mem = members[m];
        if (!mem || mem.enabled === false || !mem.statusDimensions || !mem.statusDimensions.rootCause) continue;
        var mrc = mem.statusDimensions.rootCause;
        if (mrc.gate === 'FAIL') {
          items.push({
            id: 'member:' + (mem.memberId || mem.name) + ':' + mrc.code,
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

      items.sort(function (a, b) {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return String(a.id).localeCompare(String(b.id));
      });

      return { localSignal: localSignal, cloudSignal: cloudSignal, rawItems: items };
    }

    /**
     * 计算顶栏展示快照；防抖 6s（5–10s），forceImmediate=true 时立即刷新。
     */
    function evaluate(input, evalOpts) {
      var eo = evalOpts || {};
      var now = Number(eo.now) || Date.now();
      var force = eo.forceImmediate === true;

      var collected = collectSignals(input);
      var visible = collected.rawItems.filter(function (it) { return !isDismissed(it.id, now); });
      var nextSnap = {
        mode: visible.length > 0 ? 'alert' : 'healthy',
        localSignal: collected.localSignal,
        cloudSignal: collected.cloudSignal,
        topItem: visible[0] || null,
        extraCount: Math.max(0, visible.length - 1),
        totalCount: visible.length,
        items: visible,
        summaryText: visible.length > 0
          ? (visible[0].title + (visible.length > 1 ? (' +' + (visible.length - 1) + ' 项') : ''))
          : '健康 · 无异常',
        debounced: false,
        evaluatedAt: now
      };

      // 首次评估、显式强制刷新、或最高优异常升级（priority 更小）时立即更新；其余抖动在 debounceMs 内抑制
      var escalated = Boolean(
        lastSnapshot &&
        nextSnap.topItem &&
        (!lastSnapshot.topItem || nextSnap.topItem.priority < lastSnapshot.topItem.priority)
      );
      if (!lastSnapshot || force || escalated || (now - lastCommitAt) >= debounceMs) {
        lastCommitAt = now;
        lastSnapshot = nextSnap;
        return nextSnap;
      }

      // 防抖窗口内保持上一稳定快照（仅标记 debounced）
      return Object.assign({}, lastSnapshot, { debounced: true });
    }

    return {
      PRIORITY: PRIORITY,
      debounceMs: debounceMs,
      collectSignals: collectSignals,
      evaluate: evaluate,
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
    createTopbarExceptionEngine: createTopbarExceptionEngine
  };
});
