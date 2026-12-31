// 统一线性 SVG 图标库（AI Farm V2.1 设计系统底座）
//
// 约束：
// - 全部为自绘极简几何线性 SVG（24×24 viewBox，fill="none"，stroke="currentColor"，stroke-width="1.75"），
//   零第三方受限资源、零复制 Apple SF Symbol SVG、零外部网络请求。
// - 装饰图标默认 aria-hidden="true" focusable="false"；语义图标传入 opts.label 后输出 role="img" aria-label="..."。
// - 兼容旧文件名映射（LEGACY_ICON_MAP），供迁移期组件平滑回退，不引用 assets/naiwa/。
'use strict';

(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = mod;
  }
  if (root) {
    root.Icons = mod;
    root.uiIcon = mod.svg;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  function escAttr(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escXml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 24×24 线性图标路径集合（全部使用 stroke="currentColor" 遵循深浅色与高对比度模式）
  const ICON_PATHS = Object.freeze({
    // 品牌与工作区
    'brand': '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    'project': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',

    // 导航与分区
    'home': '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>',
    'dispatch': '<path d="M21 3L10 14"/><path d="M21 3l-7 18-4-7-7-4 18-7z"/>',
    'running': '<polyline points="3 12 7 12 10 5 14 19 17 12 21 12"/>',
    'review': '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
    'library': '<path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6z"/><path d="M8 13h8M8 16h5"/>',
    'history': '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/><polyline points="12 7 12 12 15.5 14"/>',
    'cloud': '<path d="M7 18h10a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.2 8.7 3.8 3.8 0 0 0 7 18z"/>',
    'alerts': '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.7 20a2 2 0 0 1-3.4 0"/>',
    'screen': '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    'members': '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.2a4.5 4.5 0 0 1 4 4.8"/>',
    'workbench': '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="8" cy="6" r="2" fill="var(--card-bg, #fff)"/><circle cx="16" cy="12" r="2" fill="var(--card-bg, #fff)"/><circle cx="10" cy="18" r="2" fill="var(--card-bg, #fff)"/>',
    'settings': '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    'models': '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.8"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
    'mcp': '<path d="M9 7V3M15 7V3"/><path d="M6 7h12v3a6 6 0 0 1-12 0V7z"/><path d="M12 16v5"/>',

    // 状态图标（供 STATUS_ICON / statusTag 使用）
    'status-idle': '<circle cx="12" cy="12" r="8.5" stroke-dasharray="3 3"/>',
    'status-waiting': '<circle cx="12" cy="12" r="8.5"/><polyline points="12 7.5 12 12 15 13.8"/>',
    'status-running': '<circle cx="12" cy="12" r="8.5"/><polygon points="10.2 8.7 15.8 12 10.2 15.3 10.2 8.7"/>',
    'status-confirm': '<circle cx="12" cy="12" r="8.5"/><line x1="12" y1="8" x2="12" y2="12.5"/><circle cx="12" cy="16" r="0.6" fill="currentColor" stroke="none"/>',
    'status-done': '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.8-4.9"/>',
    'status-error': '<circle cx="12" cy="12" r="8.5"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"/>',
    'status-offline': '<circle cx="12" cy="12" r="8.5"/><line x1="6.3" y1="17.7" x2="17.7" y2="6.3"/>',
    'status-connecting': '<path d="M7 10l3-3 3 3"/><path d="M10 7v10"/><path d="M17 14l-3 3-3-3"/><path d="M14 17V7"/>',
    'status-warning': '<path d="M10.4 4.2L2.8 17.6A1.8 1.8 0 0 0 4.4 20h15.2a1.8 1.8 0 0 0 1.6-2.4L13.6 4.2a1.8 1.8 0 0 0-3.2 0z"/><line x1="12" y1="9.2" x2="12" y2="13.5"/><circle cx="12" cy="16.5" r="0.6" fill="currentColor" stroke="none"/>',

    // 告警专用图标（保证 alert-stalled 与 alert-confirm 路径完全不同）
    'alert-stalled': '<path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3L8.3 3z"/><path d="M12 8v5"/><path d="M12 16.5h.01"/>',
    'alert-confirm': '<path d="M18 11.5V6a1.5 1.5 0 0 0-3 0v4.5"/><path d="M15 10V4.5a1.5 1.5 0 0 0-3 0V10"/><path d="M12 10V5.5a1.5 1.5 0 0 0-3 0V12"/><path d="M9 12V8.5a1.5 1.5 0 0 0-3 0V14a6 6 0 0 0 12 0v-2.5"/>',

    // 成员角色中性图标（用于旧头像回退与默认成员标识）
    'role-orchestrator': '<circle cx="12" cy="12" r="8.5"/><polygon points="15.8 8.2 13.4 13.4 8.2 15.8 10.6 10.6 15.8 8.2"/>',
    'role-worker': '<rect x="3" y="4.5" width="18" height="15" rx="2"/><polyline points="7.5 9.5 10.5 12 7.5 14.5"/><line x1="12.5" y1="14.5" x2="16.5" y2="14.5"/>',
    'role-reviewer': '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6L12 3z"/><path d="M8.8 12l2.2 2.2 4.2-4.3"/>',
    'role-writer': '<path d="M6 3.5h8l4 4V19a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5z"/><path d="M14 3.5V8h4"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="15.5" x2="13" y2="15.5"/>',
    'role-external': '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="3.8" ry="8.5"/><line x1="3.8" y1="9" x2="20.2" y2="9"/><line x1="3.8" y1="15" x2="20.2" y2="15"/>',
    'role-default': '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5a7 7 0 0 1 14 0"/>'
  });

  // 旧文件名兼容映射表（确保过渡期任何传入旧 *.png 的调用都映射到中性线性图标）
  const LEGACY_ICON_MAP = Object.freeze({
    'app_icon.png': 'brand',
    'app_icon': 'brand',
    'compact.png': 'project',
    'compact': 'project',
    'dashboard.png': 'home',
    'dashboard': 'home',
    'dispatch.png': 'dispatch',
    'running.png': 'running',
    'review.png': 'review',
    'library.png': 'library',
    'history.png': 'history',
    'members.png': 'members',
    'settings.png': 'settings',
    'mcp.png': 'models',
    'hero.png': 'brand',
    'status/idle.png': 'status-idle',
    'status/working.png': 'status-running',
    'status/waiting.png': 'status-waiting',
    'status/approval.png': 'status-confirm',
    'status/success.png': 'status-done',
    'status/error.png': 'status-error',
    'status/offline.png': 'status-offline',
    'status/connecting.png': 'status-connecting',
    'status/celebration.png': 'status-done'
  });

  const ICON_NAMES = Object.freeze(Object.keys(ICON_PATHS));

  function resolveName(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'status-idle';
    if (Object.prototype.hasOwnProperty.call(ICON_PATHS, s)) return s;
    const stripped = s.replace(/^\/+/, '').replace(/^assets\/naiwa\//i, '').replace(/\\/g, '/');
    if (Object.prototype.hasOwnProperty.call(LEGACY_ICON_MAP, stripped)) {
      return LEGACY_ICON_MAP[stripped];
    }
    if (Object.prototype.hasOwnProperty.call(ICON_PATHS, stripped)) return stripped;
    if (/^members\//i.test(stripped)) return 'role-default';
    return 'status-idle';
  }

  function svg(name, opts) {
    const o = opts || {};
    const key = resolveName(name);
    const body = ICON_PATHS[key] || ICON_PATHS['status-idle'];
    const size = Math.max(10, Math.min(96, Math.round(Number(o.size) || 18)));
    const cls = ['ui-icon', o.className ? String(o.className).trim() : ''].filter(Boolean).join(' ');
    const label = o.label ? String(o.label).trim() : '';
    const a11y = label
      ? `role="img" aria-label="${escAttr(label)}"`
      : 'aria-hidden="true"';
    return `<svg class="${escAttr(cls)}" data-icon="${escAttr(key)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" focusable="false" ${a11y}>${body}</svg>`;
  }

  /**
   * 为仅接受 <img src> 的旧调用路径生成安全的中性 SVG Data URI（符合 CSP img-src 'self' data:）。
   * 绝不引用 assets/naiwa/ 或外部 URL。
   */
  function neutralAvatarDataUri(initials, roleIconName) {
    const txt = String(initials || '').trim().slice(0, 2).toUpperCase();
    let inner;
    if (txt) {
      inner = `<text x="24" y="24" text-anchor="middle" dominant-baseline="central" font-family="system-ui,-apple-system,Segoe UI,PingFang SC,Microsoft YaHei UI,sans-serif" font-size="16" font-weight="600" fill="#1D1D1F">${escXml(txt)}</text>`;
    } else {
      const iconKey = resolveName(roleIconName || 'role-default');
      const body = ICON_PATHS[iconKey] || ICON_PATHS['role-default'];
      inner = `<g transform="translate(12 12) scale(1)" fill="none" stroke="#636366" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
    }
    const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48"><rect width="48" height="48" rx="11" fill="#F2F2F7"/><rect x="0.75" y="0.75" width="46.5" height="46.5" rx="10.25" fill="none" stroke="#D1D1D6" stroke-width="1.5"/>${inner}</svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(rawSvg);
  }

  return {
    ICON_PATHS,
    LEGACY_ICON_MAP,
    ICON_NAMES,
    resolveName,
    svg,
    neutralAvatarDataUri
  };
});
