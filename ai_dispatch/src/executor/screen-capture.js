// AI Farm Windows 执行器 · 画面截图采集与本机状态文件模块
//
// 安全与稳定性约束：
//   1. 默认关闭，仅当 AI_FARM_SCREEN_MONITOR_ENABLED=1/true 时启动定时截图；
//   2. 零第三方 npm 依赖：Windows 下调用内置 PowerShell + .NET System.Drawing + Win32 API（shell: false）；
//   3. 参数一律通过环境变量传递，绝不把窗口标题或路径拼接进脚本源码；
//   4. 截取目标窗口失败时安静跳过；任何截图或上传异常均被隔离捕获，绝不影响执行器主任务循环；
//   5. 本机状态文件（mode 0600 原子写）仅记录时间/哈希/状态/统计，绝不保存图片字节、OCR 原文或令牌。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const MAX_SCREENSHOT_BYTES = 512000;
const DEFAULT_INTERVAL_MS = 60000;

const WIN_CAPTURE_PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '$mode = [string]$env:AI_FARM_CAP_MODE',
  '$titleKw = [string]$env:AI_FARM_CAP_TITLE',
  '$fallbackFs = ([string]$env:AI_FARM_CAP_FALLBACK) -eq "1"',
  '$outPath = [string]$env:AI_FARM_CAP_OUT',
  '$initQ = [int]$env:AI_FARM_CAP_QUALITY',
  '$maxBytes = [int]$env:AI_FARM_CAP_MAX_BYTES',
  'if (-not $outPath) { throw "missing_out_path" }',
  'if ($initQ -lt 20 -or $initQ -gt 95) { $initQ = 70 }',
  'if ($maxBytes -le 0) { $maxBytes = 512000 }',
  'Add-Type -AssemblyName System.Drawing',
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Text;',
  'using System.Runtime.InteropServices;',
  'public static class AiFarmWinCap {',
  '  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
  '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
  '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
  '  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);',
  '  public static IntPtr FindWindowByKeyword(string kw, out RECT foundRect) {',
  '    IntPtr hit = IntPtr.Zero;',
  '    RECT best = new RECT();',
  '    string needle = (kw ?? "").Trim().ToLowerInvariant();',
  '    if (needle.Length == 0) { foundRect = best; return hit; }',
  '    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {',
  '      if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;',
  '      StringBuilder sb = new StringBuilder(512);',
  '      if (GetWindowText(hWnd, sb, sb.Capacity) <= 0) return true;',
  '      string title = sb.ToString();',
  '      if (title.ToLowerInvariant().Contains(needle)) {',
  '        RECT r; if (GetWindowRect(hWnd, out r) && (r.Right - r.Left) > 80 && (r.Bottom - r.Top) > 60) {',
  '          hit = hWnd; best = r; return false;',
  '        }',
  '      }',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    foundRect = best; return hit;',
  '  }',
  '}',
  '"@',
  '$targetName = "fullscreen"',
  '$bmp = $null',
  'if ($mode -eq "window") {',
  '  $rect = New-Object AiFarmWinCap+RECT',
  '  $hwnd = [AiFarmWinCap]::FindWindowByKeyword($titleKw, [ref]$rect)',
  '  if ($hwnd -ne [IntPtr]::Zero) {',
  '    $w = $rect.Right - $rect.Left',
  '    $h = $rect.Bottom - $rect.Top',
  '    $bmp = New-Object System.Drawing.Bitmap($w, $h)',
  '    $g = [System.Drawing.Graphics]::FromImage($bmp)',
  '    $hdc = $g.GetHdc()',
  '    $pwOk = [AiFarmWinCap]::PrintWindow($hwnd, $hdc, 2)',
  '    $g.ReleaseHdc($hdc)',
  '    if (-not $pwOk) { $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($w, $h))) }',
  '    $g.Dispose()',
  '    $targetName = "window:" + $titleKw',
  '  } elseif (-not $fallbackFs) {',
  '    [Console]::Out.Write("SKIP:window_not_found")',
  '    exit 0',
  '  }',
  '}',
  'if ($null -eq $bmp) {',
  '  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds',
  '  $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)',
  '  $g = [System.Drawing.Graphics]::FromImage($bmp)',
  '  $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)',
  '  $g.Dispose()',
  '  $targetName = "fullscreen"',
  '}',
  '$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1',
  '$qualities = @($initQ, 55, 40, 30) | Select-Object -Unique',
  '$scales = @(1.0, 0.75, 0.5)',
  '$saved = $false',
  'try {',
  '  foreach ($sc in $scales) {',
  '    $cur = $bmp',
  '    $resized = $false',
  '    if ($sc -lt 0.99) {',
  '      $nw = [Math]::Max(320, [int]($bmp.Width * $sc))',
  '      $nh = [Math]::Max(200, [int]($bmp.Height * $sc))',
  '      $cur = New-Object System.Drawing.Bitmap($bmp, $nw, $nh)',
  '      $resized = $true',
  '    }',
  '    try {',
  '      foreach ($q in $qualities) {',
  '        $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)',
  '        $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$q)',
  '        $cur.Save($outPath, $codec, $ep)',
  '        $ep.Dispose()',
  '        $len = (Get-Item -LiteralPath $outPath).Length',
  '        if ($len -gt 0 -and $len -le $maxBytes) { $saved = $true; break }',
  '      }',
  '    } finally {',
  '      if ($resized) { $cur.Dispose() }',
  '    }',
  '    if ($saved) { break }',
  '  }',
  '} finally {',
  '  $bmp.Dispose()',
  '}',
  'if (-not $saved) { throw "jpeg_exceeds_max_bytes" }',
  '[Console]::Out.Write("OK:" + $targetName)'
].join('\n');

function writeStateAtomic(stateFile, data) {
  if (!stateFile) return;
  const resolved = path.resolve(stateFile);
  const dir = path.dirname(resolved);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${resolved}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, resolved);
    try { fs.chmodSync(resolved, 0o600); } catch (e) { /* ignore on Windows */ }
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
}

function captureWindowsScreenJpeg(options) {
  const o = options || {};
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, skipped: true, reason: 'non_windows_platform' });
  }
  const mode = o.mode === 'fullscreen' ? 'fullscreen' : 'window';
  const windowTitle = String(o.windowTitle || 'Antigravity').trim().slice(0, 120) || 'Antigravity';
  const fallbackFullscreen = o.fallbackFullscreen === true;
  const quality = Math.max(20, Math.min(95, Math.round(Number(o.quality) || 70)));
  const maxBytes = Math.max(1024, Math.min(MAX_SCREENSHOT_BYTES, Math.round(Number(o.maxBytes) || MAX_SCREENSHOT_BYTES)));
  const timeoutMs = Math.max(2000, Number(o.timeoutMs) || 12000);
  const tmpFile = path.join(os.tmpdir(), `aifarm-cap-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.jpg`);

  return new Promise(resolve => {
    const cleanup = () => {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (e) { /* ignore */ }
    };
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_CAPTURE_PS_SCRIPT], {
        shell: false,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 64 * 1024,
        env: Object.assign({}, process.env, {
          AI_FARM_CAP_MODE: mode,
          AI_FARM_CAP_TITLE: windowTitle,
          AI_FARM_CAP_FALLBACK: fallbackFullscreen ? '1' : '0',
          AI_FARM_CAP_OUT: tmpFile,
          AI_FARM_CAP_QUALITY: String(quality),
          AI_FARM_CAP_MAX_BYTES: String(maxBytes)
        })
      }, (err, stdout) => {
        if (err) {
          cleanup();
          return resolve({ ok: false, skipped: false, error: '截图进程失败' });
        }
        const marker = String(stdout || '').trim();
        if (marker.startsWith('SKIP:')) {
          cleanup();
          return resolve({ ok: false, skipped: true, reason: marker.slice(5) || 'window_not_found' });
        }
        if (!fs.existsSync(tmpFile)) {
          cleanup();
          return resolve({ ok: false, skipped: false, error: '未生成截图文件' });
        }
        try {
          const buf = fs.readFileSync(tmpFile);
          cleanup();
          if (buf.length < 4 || buf.length > maxBytes || buf[0] !== 0xFF || buf[1] !== 0xD8 || buf[2] !== 0xFF) {
            return resolve({ ok: false, skipped: false, error: '截图 JPEG 格式或大小无效' });
          }
          const target = marker.startsWith('OK:') ? marker.slice(3) : mode;
          return resolve({ ok: true, buffer: buf, captureTarget: target.slice(0, 80) });
        } catch (readErr) {
          cleanup();
          return resolve({ ok: false, skipped: false, error: '读取截图临时文件失败' });
        }
      });
    } catch (spawnErr) {
      cleanup();
      resolve({ ok: false, skipped: false, error: '无法启动截图命令' });
    }
  });
}

class ScreenCaptureAgent {
  constructor(options) {
    const o = options || {};
    this.enabled = o.enabled === true;
    this.client = o.client || null;
    this.executorId = String(o.executorId || '').trim();
    this.stateFile = o.stateFile ? path.resolve(String(o.stateFile)) : '';
    this.intervalMs = Number.isFinite(Number(o.intervalMs))
      ? Math.max(50, Math.round(Number(o.intervalMs)))
      : DEFAULT_INTERVAL_MS;
    this.windowTitle = String(o.windowTitle || 'Antigravity').trim() || 'Antigravity';
    this.mode = o.mode === 'fullscreen' ? 'fullscreen' : 'window';
    this.fallbackFullscreen = o.fallbackFullscreen === true;
    this.jpegQuality = Math.max(20, Math.min(95, Math.round(Number(o.jpegQuality) || 70)));
    this.getCurrentTaskId = typeof o.getCurrentTaskId === 'function' ? o.getCurrentTaskId : (() => '');
    this.captureFn = typeof o.captureFn === 'function' ? o.captureFn : captureWindowsScreenJpeg;
    this.logger = o.logger || null;
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();

    this._running = false;
    this._timer = null;
    this._inflight = null;
    this.state = {
      schemaVersion: 1,
      enabled: this.enabled,
      executorId: this.executorId,
      mode: this.mode,
      windowTitle: this.windowTitle,
      intervalMs: this.intervalMs,
      lastCapturedAt: null,
      lastUploadedAt: null,
      lastHash: '',
      consecutiveSameHash: 0,
      lastSizeBytes: 0,
      captureTarget: '',
      lastStatus: this.enabled ? 'idle' : 'disabled',
      lastError: '',
      uploadCount: 0,
      skipCount: 0,
      failCount: 0,
      updatedAt: this.now()
    };
  }

  _persistState() {
    this.state.updatedAt = this.now();
    writeStateAtomic(this.stateFile, this.state);
  }

  _scheduleNext() {
    if (!this._running) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      if (!this._running) return;
      this._inflight = this.captureAndUploadOnce()
        .catch(() => {})
        .finally(() => {
          this._inflight = null;
          this._scheduleNext();
        });
    }, this.intervalMs);
    if (this._timer.unref) this._timer.unref();
  }

  start() {
    if (!this.enabled) {
      this.state.enabled = false;
      this.state.lastStatus = 'disabled';
      this._persistState();
      return false;
    }
    if (this._running) return true;
    this._running = true;
    this.state.enabled = true;
    this._persistState();
    this._scheduleNext();
    return true;
  }

  async stop(waitMs) {
    this._running = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._inflight) {
      await Promise.race([
        this._inflight,
        new Promise(resolve => {
          const t = setTimeout(resolve, Math.max(100, Number(waitMs) || 2000));
          if (t.unref) t.unref();
        })
      ]);
    }
  }

  getState() {
    return Object.assign({}, this.state);
  }

  async captureAndUploadOnce() {
    if (!this.enabled) {
      return { ok: true, skipped: true, reason: 'disabled' };
    }
    const ts = this.now();
    try {
      const cap = await this.captureFn({
        mode: this.mode,
        windowTitle: this.windowTitle,
        fallbackFullscreen: this.fallbackFullscreen,
        quality: this.jpegQuality,
        maxBytes: MAX_SCREENSHOT_BYTES
      });
      if (!cap || cap.skipped) {
        this.state.skipCount += 1;
        this.state.lastStatus = 'skipped';
        this.state.lastError = (cap && cap.reason) ? String(cap.reason).slice(0, 120) : 'window_not_found';
        this._persistState();
        return { ok: true, skipped: true, reason: this.state.lastError };
      }
      if (!cap.ok || !Buffer.isBuffer(cap.buffer)) {
        this.state.failCount += 1;
        this.state.lastStatus = 'capture_failed';
        this.state.lastError = (cap && cap.error) ? String(cap.error).slice(0, 160) : 'capture_failed';
        this._persistState();
        return { ok: false, error: this.state.lastError };
      }

      const buf = cap.buffer;
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      if (this.state.lastHash && this.state.lastHash === hash) {
        this.state.consecutiveSameHash += 1;
      } else {
        this.state.lastHash = hash;
        this.state.consecutiveSameHash = 1;
      }
      this.state.lastCapturedAt = ts;
      this.state.lastSizeBytes = buf.length;
      this.state.captureTarget = String(cap.captureTarget || this.mode).slice(0, 80);

      if (!this.client || typeof this.client.uploadScreenshot !== 'function') {
        this.state.failCount += 1;
        this.state.lastStatus = 'no_client';
        this.state.lastError = '缺少上传客户端';
        this._persistState();
        return { ok: false, error: this.state.lastError };
      }

      const taskId = String(this.getCurrentTaskId() || '').trim();
      await this.client.uploadScreenshot(buf, {
        taskId,
        captureTarget: this.state.captureTarget,
        capturedAt: ts
      });

      this.state.lastUploadedAt = this.now();
      this.state.uploadCount += 1;
      this.state.lastStatus = 'ok';
      this.state.lastError = '';
      this._persistState();
      return { ok: true, hash, sizeBytes: buf.length };
    } catch (err) {
      // 任何异常只记本机状态与脱敏提示，绝不向上抛出影响任务主循环
      this.state.failCount += 1;
      this.state.lastStatus = 'upload_failed';
      this.state.lastError = String((err && err.message) || '截图上报失败').slice(0, 160);
      this._persistState();
      if (this.logger && typeof this.logger.warn === 'function') {
        try { this.logger.warn(`画面监测上报失败（不影响主任务）：${this.state.lastError}`); } catch (e) { /* ignore */ }
      }
      return { ok: false, error: this.state.lastError };
    }
  }
}

module.exports = {
  MAX_SCREENSHOT_BYTES,
  DEFAULT_INTERVAL_MS,
  captureWindowsScreenJpeg,
  ScreenCaptureAgent
};
