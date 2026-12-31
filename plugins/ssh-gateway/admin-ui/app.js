(function () {
  'use strict';

  var PLUGIN = 'ssh-gateway';
  var state = {
    tab: 'targets',
    targets: [],
    tokens: [],
    settings: null,
    overview: null,
    events: [],
    modal: null,
    generated: null,
    error: '',
  };
  var bridgeSeq = 0;
  var bridgePending = new Map();

  var content = document.getElementById('content');
  var modalRoot = document.getElementById('modal-root');
  var toastEl = document.getElementById('toast');
  var secretPanel = document.getElementById('secret-panel');
  var secretValue = document.getElementById('secret-value');
  var overviewEl = document.getElementById('overview');
  var warningEl = document.getElementById('bridge-warning');

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(message, kind) {
    toastEl.textContent = message;
    toastEl.className = 'toast' + (kind === 'error' ? ' error' : '');
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(function () { toastEl.classList.add('hidden'); }, 4200);
  }

  function embedded() {
    return window.parent !== window;
  }

  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || data.type !== 'cloudbox:plugin-admin-response' || typeof data.id !== 'string') return;
    var pending = bridgePending.get(data.id);
    if (!pending) return;
    bridgePending.delete(data.id);
    window.clearTimeout(pending.timer);
    pending.resolve(data);
  });

  function bridge(method, path, body) {
    if (!embedded()) return Promise.reject(Object.assign(new Error('请从 CloudBox 管理端打开此页面'), { code: 'NO_ADMIN_BRIDGE' }));
    return new Promise(function (resolve, reject) {
      var id = 'admin-' + (++bridgeSeq) + '-' + Date.now();
      var timer = window.setTimeout(function () {
        bridgePending.delete(id);
        reject(Object.assign(new Error('管理请求超时'), { code: 'ADMIN_BRIDGE_TIMEOUT' }));
      }, 20000);
      bridgePending.set(id, { resolve: resolve, timer: timer });
      window.parent.postMessage({
        type: 'cloudbox:plugin-admin-request',
        id: id,
        plugin: PLUGIN,
        method: method,
        path: path,
        body: body,
      }, '*');
    }).then(function (response) {
      if (response.ok === false) {
        throw Object.assign(new Error(response.error || '管理请求失败'), { code: 'ADMIN_BRIDGE_FAILED' });
      }
      var status = Number(response.status) || 500;
      var payload = response.body || {};
      if (status >= 400) {
        throw Object.assign(new Error(payload.message || ('请求失败（HTTP ' + status + '）')), {
          code: payload.code || ('HTTP_' + status), status: status,
        });
      }
      return payload;
    });
  }

  function errorMessage(error) {
    return error && typeof error.message === 'string' ? error.message : '操作失败';
  }

  function parseDetail(event) {
    if (event && event.detail && typeof event.detail === 'object') return event.detail;
    if (event && typeof event.detail === 'string') {
      try {
        var parsed = JSON.parse(event.detail);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch (error) { return {}; }
    }
    return {};
  }

  function formatBytes(n) {
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return String(n) + ' B';
  }

  function formatTime(ms) {
    if (!Number.isFinite(ms)) return '—';
    try { return new Date(ms).toLocaleString(); } catch (error) { return String(ms); }
  }

  function seconds(ms) { return String(Math.round(Number(ms) / 1000)); }
  function millis(value) { return Math.round(Number(value) * 1000); }

  function actorLabel(event, detail) {
    if (detail.apiTokenName || detail.apiTokenId) return 'Token ' + (detail.apiTokenName || '') + (detail.apiTokenId ? ' · ' + detail.apiTokenId : '');
    if (event.actorType === 'admin') return '管理员 ' + (detail.adminUsername || event.actorId || '');
    if (event.actorType === 'user') return '用户 ' + (detail.username || event.actorId || '');
    return event.actorType || 'system';
  }

  function statusBadge(value) {
    var active = value === 'active' || value === 'success' || value === 'enabled' || value === 'ok';
    var cls = active ? 'ok' : (String(value).match(/denied|error|revoked|expired|disabled/) ? 'err' : 'off');
    return '<span class="badge ' + cls + '">' + esc(value || 'unknown') + '</span>';
  }

  function renderOverview() {
    if (!state.overview) {
      overviewEl.innerHTML = '';
      return;
    }
    var runtime = state.overview.runtime || {};
    var targets = runtime.targets || {};
    var operations = runtime.operations || {};
    overviewEl.innerHTML =
      '<span class="meta-pill">目标 <strong>' + esc(targets.enabled ?? 0) + '/' + esc(targets.total ?? 0) + '</strong></span>' +
      '<span class="meta-pill">活动会话/命令 <strong>' + esc(operations.active ?? 0) + '/' + esc(operations.max ?? 0) + '</strong></span>' +
      '<span class="meta-pill">v' + esc(runtime.version || '') + '</span>';
  }

  function renderTabs() {
    var tabs = document.querySelectorAll('[data-tab]');
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].classList.toggle('active', tabs[i].getAttribute('data-tab') === state.tab);
    }
  }

  function renderTargets() {
    var html = '<div class="section-head"><div><h2>SSH 目标</h2><p>管理员预置目标；所有已登录网盘用户都可以使用已启用目标，无需逐用户授权。普通用户只能看到名称、标签与描述。</p></div>' +
      '<button type="button" class="btn primary" data-action="new-target">新增目标</button></div>';
    if (state.targets.length === 0) {
      html += '<div class="empty">还没有 SSH 目标。点击「新增目标」录入 Hyper-V 虚拟机或其他服务器的连接信息。</div>';
      return html;
    }
    html += '<div class="cards">';
    for (var i = 0; i < state.targets.length; i += 1) {
      var t = state.targets[i];
      var hk = t.hostKey;
      var authLabel = t.authType === 'privateKey' ? '私钥' : '密码';
      var hostKeyLabel = hk
        ? '<span class="badge ' + (hk.pinnedAt ? 'ok' : 'warn') + '">' + (hk.pinnedAt ? '已固定' : 'TOFU 已信任') + '</span>'
        : '<span class="badge off">未记录</span>';
      html += '<article class="card">' +
        '<div class="card-top"><div><h3 class="card-title">' + esc(t.name) + '</h3>' +
        '<p class="card-sub">' + esc(t.host) + ':' + esc(t.port) + ' · ' + esc(t.username) + ' · ' + esc(authLabel) + '</p></div>' +
        '<div class="card-actions">' +
        '<button type="button" class="btn small" data-action="edit-target" data-id="' + esc(t.id) + '">编辑</button>' +
        '<button type="button" class="btn small danger" data-action="delete-target" data-id="' + esc(t.id) + '">删除</button>' +
        '</div></div>' +
        '<div class="card-grid">' +
        '<span>状态：' + (t.enabled ? '<span class="badge ok">已启用</span>' : '<span class="badge off">已禁用</span>') + '</span>' +
        '<span>认证：' + (t.authType === 'password' ? '密码' : '私钥') + ' · 凭据' + ((t.passwordSet || t.privateKeySet) ? '已保存' : '未保存') + '</span>' +
        '<span>任意命令：<b>' + (t.allowAnyExec ? '允许' : '仅白名单') + '</b> · 白名单 <b>' + esc(t.execWhitelist.length) + '</b> 条</span>' +
        '<span>目标并发：<b>' + (t.maxConcurrent > 0 ? esc(t.maxConcurrent) : '跟随全局') + '</b></span>' +
        '<span>主机密钥：' + hostKeyLabel + '</span>' +
        '</div>' +
        (hk ? '<div class="card-grid"><span>指纹：<span class="fingerprint">' + esc(hk.fingerprint) + '</span></span></div>' : '') +
        (t.description ? '<p class="card-sub">' + esc(t.description) + '</p>' : '') +
        (t.tags.length ? '<div class="tag-row">' + t.tags.map(function (tag) { return '<span class="tag">' + esc(tag) + '</span>'; }).join('') + '</div>' : '') +
        '</article>';
    }
    html += '</div>';
    return html;
  }

  function renderTokens() {
    var html = '<div class="section-head"><div><h2>API Token</h2><p>每个 Token 独立限定目标、connect/exec 权限、限流、并发与有效期。明文只在创建时返回一次，服务端只保存 SHA-256 哈希。</p></div>' +
      '<button type="button" class="btn primary" data-action="new-token">生成 Token</button></div>';
    if (state.tokens.length === 0) {
      html += '<div class="empty">还没有 API Token。生成后远端脚本可使用 <code>Authorization: Bearer &lt;token&gt;</code> 调用 <code>/exec</code>。</div>';
      return html;
    }
    html += '<div class="cards">';
    for (var i = 0; i < state.tokens.length; i += 1) {
      var token = state.tokens[i];
      var names = (token.configIds || []).map(function (id) {
        var found = state.targets.find(function (t) { return t.id === id; });
        return found ? found.name : id;
      });
      var active = token.status === 'active';
      html += '<article class="card"><div class="card-top"><div><h3 class="card-title">' + esc(token.name) + '</h3>' +
        '<p class="card-sub">' + esc(token.id) + '</p></div><div class="card-actions">' +
        (active ? '<button type="button" class="btn small danger" data-action="revoke-token" data-id="' + esc(token.id) + '">撤销</button>' : '') +
        '</div></div>' +
        '<div class="card-grid">' +
        '<span>状态：' + statusBadge(token.status) + '</span>' +
        '<span>权限：' + (token.permissions.connect ? '<span class="badge info">connect</span> ' : '') + (token.permissions.exec ? '<span class="badge info">exec</span>' : '') + '</span>' +
        '<span>允许目标：<b>' + esc(names.length ? names.join('、') : '（未选择，无法访问任何目标）') + '</b></span>' +
        '<span>限流：<b>' + esc(token.rateLimit.maxRequests) + '</b> 次 / <b>' + esc(token.rateLimit.windowSeconds) + '</b> 秒</span>' +
        '<span>最大并发：<b>' + esc(token.maxConcurrent) + '</b></span>' +
        '<span>有效期至：<b>' + (token.expiresAt ? esc(formatTime(token.expiresAt)) : '永久（可随时撤销）') + '</b></span>' +
        '<span>创建：' + esc(formatTime(token.createdAt)) + ' · 最近使用：' + esc(token.lastUsedAt ? formatTime(token.lastUsedAt) : '—') + '</span>' +
        (token.revokedAt ? '<span>撤销时间：' + esc(formatTime(token.revokedAt)) + '</span>' : '') +
        '</div></article>';
    }
    html += '</div>';
    return html;
  }

  function renderSettings() {
    var s = state.settings;
    if (!s) return '<div class="empty">设置暂不可用。</div>';
    return '<div class="section-head"><div><h2>资源与安全</h2><p>超时单位在界面上为秒，保存时转换为毫秒。受保护主机清单支持主机名、IP 与 CIDR，始终在建立连接前校验。</p></div></div>' +
      '<form id="settings-form" class="card"><div class="form-grid">' +
      '<label class="field">Web 终端空闲超时（秒）<input name="idleTimeoutSec" type="number" min="1" max="86400" step="1" value="' + esc(seconds(s.idleTimeoutMs)) + '" required /><span class="hint">无输入/输出达到该时长后自动断开。</span></label>' +
      '<label class="field">Web 会话最大时长（秒）<input name="maxSessionDurationSec" type="number" min="1" max="86400" step="1" value="' + esc(seconds(s.maxSessionDurationMs)) + '" required /><span class="hint">无论是否有活动，达到上限即断开。</span></label>' +
      '<label class="field">/exec 默认超时（秒）<input name="execTimeoutSec" type="number" min="0.1" max="600" step="0.1" value="' + esc(Number(s.execTimeoutMs) / 1000) + '" required /><span class="hint">同时也是单次调用 timeoutMs 的上限。</span></label>' +
      '<label class="field">SSH 连接超时（秒）<input name="connectTimeoutSec" type="number" min="0.1" max="120" step="0.1" value="' + esc(Number(s.connectTimeoutMs) / 1000) + '" required /></label>' +
      '<label class="field">全站最大并发（会话+命令）<input name="maxConcurrent" type="number" min="1" max="128" step="1" value="' + esc(s.maxConcurrent) + '" required /></label>' +
      '<label class="field">单次 /exec 输出上限（KB）<input name="maxExecOutputKB" type="number" min="1" max="16384" step="1" value="' + esc(Number(s.maxExecOutputBytes) / 1024) + '" required /><span class="hint">stdout/stderr 分别截断，超出时返回 truncated 标记。</span></label>' +
      '<label class="field">WebSocket ticket 有效期（秒）<input name="ticketTtlSec" type="number" min="1" max="300" step="1" value="' + esc(seconds(s.ticketTtlMs)) + '" required /></label>' +
      '<label class="field">新 Token 默认限流上限（次）<input name="tokenRateLimitMax" type="number" min="1" max="100000" step="1" value="' + esc(s.tokenRateLimitMax) + '" required /></label>' +
      '<label class="field">新 Token 默认限流窗口（秒）<input name="tokenRateLimitWindowSec" type="number" min="1" max="86400" step="1" value="' + esc(s.tokenRateLimitWindowSeconds) + '" required /></label>' +
      '<label class="field">新 Token 默认最大并发<input name="tokenMaxConcurrent" type="number" min="1" max="64" step="1" value="' + esc(s.tokenMaxConcurrent) + '" required /></label>' +
      '<label class="field full">受保护主机 / IP / CIDR 清单<textarea name="protectedHosts" rows="4" placeholder="例如：&#10;192.168.1.10&#10;192.168.1.0/24&#10;hyperv-host.lan">' + esc((s.protectedHosts || []).join('\n')) + '</textarea><span class="hint">每行一条，最多 200 条。主机名会在每次连接前解析并校验全部地址；支持 IPv4/IPv6 CIDR。</span></label>' +
      '</div><div class="form-actions"><button type="button" class="btn ghost" data-action="reload">放弃更改</button><button type="submit" class="btn primary">保存设置</button></div></form>';
  }

  function renderAudit() {
    var html = '<div class="section-head"><div><h2>最近审计记录</h2><p>来自 CloudBox 宿主审计日志，仅显示本插件事件；不包含凭据、Token 明文或完整终端输入输出。</p></div>' +
      '<button type="button" class="btn" data-action="refresh">刷新</button></div>';
    if (state.events.length === 0) {
      html += '<div class="empty">暂无审计记录。</div>';
      return html;
    }
    html += '<div class="audit-list">';
    for (var i = 0; i < state.events.length; i += 1) {
      var e = state.events[i];
      var detail = parseDetail(e);
      var action = String(e.action || '').replace(/^plugin\.ssh-gateway\./, '');
      var target = detail.targetName || e.targetId || '—';
      var errorBits = [];
      if (detail.exitCode !== undefined && detail.exitCode !== null) errorBits.push('exit=' + detail.exitCode);
      if (detail.errorCode) errorBits.push(detail.errorCode);
      if (detail.error) errorBits.push(detail.error);
      html += '<article class="audit-row"><div class="audit-head"><div><div class="audit-action">' + esc(action) + '</div>' +
        '<div class="audit-time">' + esc(formatTime(e.ts)) + '</div></div>' + statusBadge(e.result) + '</div>' +
        '<div class="audit-meta">' +
        '<span><b>身份</b> ' + esc(actorLabel(e, detail)) + '</span>' +
        '<span><b>IP</b> ' + esc(e.ip || '—') + '</span>' +
        '<span><b>目标</b> ' + esc(target) + '</span>' +
        (detail.sessionId ? '<span><b>会话</b> ' + esc(detail.sessionId) + '</span>' : '') +
        (detail.operationId ? '<span><b>命令</b> ' + esc(detail.operationId) + '</span>' : '') +
        (errorBits.length ? '<span><b>结果</b> ' + esc(errorBits.join(' · ')) + '</span>' : '') +
        '</div>' +
        '<details class="audit-detail"><summary>查看原始详情</summary><pre>' + esc(JSON.stringify(e, null, 2)) + '</pre></details>' +
        '</article>';
    }
    html += '</div>';
    return html;
  }

  function render() {
    renderOverview();
    renderTabs();
    if (state.error) {
      content.innerHTML = '<div class="error-box">' + esc(state.error) + '</div>';
      return;
    }
    if (state.tab === 'targets') content.innerHTML = renderTargets();
    else if (state.tab === 'tokens') content.innerHTML = renderTokens();
    else if (state.tab === 'settings') content.innerHTML = renderSettings();
    else content.innerHTML = renderAudit();
    renderModal();
  }

  function targetModal(target) {
    var editing = !!target;
    var t = target || {
      name: '', host: '', port: 22, username: '', authType: 'password', tags: [], description: '',
      enabled: true, allowAnyExec: false, maxConcurrent: 0, execWhitelist: [],
      passwordSet: false, privateKeySet: false, passphraseSet: false, hostKey: null,
    };
    var hk = t.hostKey;
    return '<div class="modal-backdrop" data-modal-backdrop="1"><div class="modal" role="dialog" aria-modal="true" aria-label="SSH 目标配置">' +
      '<div class="modal-head"><div><h2>' + (editing ? '编辑 SSH 目标' : '新增 SSH 目标') + '</h2>' +
      '<p>凭据通过 CloudBox 宿主 SecretBox 加密后保存在插件私有存储中；这里永远不会回显密码、私钥或口令。</p></div>' +
      '<button type="button" class="btn ghost small" data-action="close-modal">关闭</button></div>' +
      '<div class="modal-body"><form id="target-form" data-id="' + esc(editing ? t.id : '') + '">' +
      '<div class="modal-section"><h3>连接信息</h3><div class="form-grid">' +
      '<label class="field">名称<input name="name" maxlength="80" value="' + esc(t.name) + '" required /></label>' +
      '<label class="field">主机 / IP<input name="host" maxlength="300" value="' + esc(t.host) + '" placeholder="192.168.1.20 或 vm.example.lan" required /><span class="hint">拒绝回环、链路本地、未指定、本机网卡和受保护清单地址。</span></label>' +
      '<label class="field">端口<input name="port" type="number" min="1" max="65535" value="' + esc(t.port) + '" required /></label>' +
      '<label class="field">用户名<input name="username" maxlength="128" value="' + esc(t.username) + '" autocomplete="off" required /></label>' +
      '<label class="field">认证方式<select name="authType">' +
      '<option value="password"' + (t.authType === 'password' ? ' selected' : '') + '>密码</option>' +
      '<option value="privateKey"' + (t.authType === 'privateKey' ? ' selected' : '') + '>私钥</option>' +
      '</select></label>' +
      '<label class="field">最大并发（0 = 跟随全局）<input name="maxConcurrent" type="number" min="0" max="64" step="1" value="' + esc(t.maxConcurrent) + '" required /></label>' +
      '<label class="field full' + (t.authType === 'password' ? '' : ' hidden') + '" data-auth-panel="password">密码<input name="password" type="password" autocomplete="new-password" placeholder="' + (editing && t.passwordSet ? '留空则保留已保存的密码' : '填写目标密码') + '" /><span class="hint">更新目标时留空表示保留原密码。</span></label>' +
      '<label class="field full' + (t.authType === 'privateKey' ? '' : ' hidden') + '" data-auth-panel="privateKey">私钥（OpenSSH / PEM）<textarea name="privateKey" rows="4" autocomplete="off" placeholder="' + (editing && t.privateKeySet ? '留空则保留已保存的私钥' : '-----BEGIN OPENSSH PRIVATE KEY-----') + '"></textarea><span class="hint">更新目标时留空表示保留原私钥。私钥不会回显。</span></label>' +
      '<label class="field full' + (t.authType === 'privateKey' ? '' : ' hidden') + '" data-auth-panel="privateKey">私钥口令（可选）<input name="passphrase" type="password" autocomplete="new-password" placeholder="' + (editing && t.passphraseSet ? '留空则保留已保存的口令' : '私钥未加密可留空') + '" /><span class="hint">口令仅以密文保存；留空保留原值。</span></label>' +
      '</div></div>' +
      '<div class="modal-section"><h3>展示与命令策略</h3><div class="form-grid">' +
      '<label class="field full">标签（逗号分隔）<input name="tags" maxlength="400" value="' + esc((t.tags || []).join(', ')) + '" placeholder="Hyper-V, MC, Linux" /></label>' +
      '<label class="field full">描述<input name="description" maxlength="500" value="' + esc(t.description || '') + '" /></label>' +
      '<label class="field full">/exec 白名单命令（每行一条，精确匹配）<textarea name="execWhitelist" rows="4" placeholder="systemctl status minecraft&#10;uptime">' + esc((t.execWhitelist || []).join('\n')) + '</textarea><span class="hint">Web 交互终端不受白名单限制；/exec 仅允许与某一行完全相等的命令，除非开启“允许任意命令”。</span></label>' +
      '<div class="full inline-check">' +
      '<label class="check"><input name="enabled" type="checkbox"' + (t.enabled ? ' checked' : '') + ' /> 启用该目标</label>' +
      '<label class="check"><input name="allowAnyExec" type="checkbox"' + (t.allowAnyExec ? ' checked' : '') + ' /> 允许任意 /exec 命令（关闭白名单限制）</label>' +
      '</div>' +
      '</div></div>' +
      (editing ? '<div class="modal-section"><h3>SSH 主机密钥（TOFU）</h3>' +
        (hk
          ? '<div class="hostkey-box"><span class="badge ' + (hk.pinnedAt ? 'ok' : 'warn') + '">' + (hk.pinnedAt ? '已由管理员固定' : '首次连接自动信任（TOFU）') + '</span>' +
            '<div class="fingerprint">' + esc(hk.fingerprint) + '</div>' +
            '<div class="card-sub">算法：' + esc(hk.algorithm) + ' · 首次记录：' + esc(formatTime(hk.firstSeenAt)) + (hk.pinnedAt ? ' · 固定时间：' + esc(formatTime(hk.pinnedAt)) : '') + '</div>' +
            '<div class="hostkey-actions">' + (hk.pinnedAt ? '' : '<button type="button" class="btn small" data-action="pin-hostkey" data-id="' + esc(t.id) + '">固定当前指纹</button>') +
            '<button type="button" class="btn small danger" data-action="reset-hostkey" data-id="' + esc(t.id) + '">重置指纹</button></div>' +
            '<span class="hint">指纹变化会导致连接被拒绝；仅在你确认服务器重装或密钥轮换后才重置。</span></div>'
          : '<div class="hostkey-box"><span class="badge off">尚未记录</span><p class="card-sub">首次成功建立 SSH 握手时会自动记录并展示主机密钥指纹（TOFU），同时写入宿主审计。</p></div>') +
        '</div>' : '') +
      '<div class="form-actions"><button type="button" class="btn ghost" data-action="close-modal">取消</button><button type="submit" class="btn primary">' + (editing ? '保存修改' : '创建目标') + '</button></div>' +
      '</form></div></div></div>';
  }

  function tokenModal() {
    var s = state.settings || {};
    var targetOptions = state.targets.map(function (t) {
      return '<label><input type="checkbox" name="configId" value="' + esc(t.id) + '" /> ' + esc(t.name) + '<span class="hint">' + (t.enabled ? '' : '（已禁用）') + '</span></label>';
    }).join('');
    return '<div class="modal-backdrop" data-modal-backdrop="1"><div class="modal" role="dialog" aria-modal="true" aria-label="生成 API Token">' +
      '<div class="modal-head"><div><h2>生成 API Token</h2><p>明文只在创建成功后显示一次；立即复制并妥善保存。</p></div>' +
      '<button type="button" class="btn ghost small" data-action="close-modal">关闭</button></div>' +
      '<div class="modal-body"><form id="token-form">' +
      '<div class="modal-section"><h3>基本信息</h3><div class="form-grid">' +
      '<label class="field full">名称<input name="name" maxlength="80" placeholder="例如：CI 发布脚本" required /></label>' +
      '<label class="field">有效期（留空为永久，可随时撤销）<input name="expiresAt" type="datetime-local" /></label>' +
      '<label class="field">最大并发（会话+命令）<input name="maxConcurrent" type="number" min="1" max="64" step="1" value="' + esc(s.tokenMaxConcurrent || 2) + '" required /></label>' +
      '<label class="field">限流上限（次）<input name="rateMax" type="number" min="1" max="100000" step="1" value="' + esc(s.tokenRateLimitMax || 60) + '" required /></label>' +
      '<label class="field">限流窗口（秒）<input name="rateWindow" type="number" min="1" max="86400" step="1" value="' + esc(s.tokenRateLimitWindowSeconds || 60) + '" required /></label>' +
      '</div><div class="inline-check" style="margin-top:10px">' +
      '<label class="check"><input name="permExec" type="checkbox" checked /> exec：执行命令</label>' +
      '<label class="check"><input name="permConnect" type="checkbox" checked /> connect：建立交互会话</label>' +
      '</div></div>' +
      '<div class="modal-section"><h3>允许的 SSH 目标（configId）</h3>' +
      (targetOptions ? '<div class="check-list">' + targetOptions + '</div>' : '<div class="empty">请先创建 SSH 目标。</div>') +
      '<span class="hint" style="display:block;margin-top:6px">一个都不勾选时 Token 无法访问任何目标；白名单 /exec 规则仍按目标配置生效。</span></div>' +
      '<div class="form-actions"><button type="button" class="btn ghost" data-action="close-modal">取消</button><button type="submit" class="btn primary">生成 Token</button></div>' +
      '</form></div></div></div>';
  }

  function renderModal() {
    if (!state.modal) { modalRoot.innerHTML = ''; return; }
    if (state.modal.type === 'target') modalRoot.innerHTML = targetModal(state.modal.target);
    else if (state.modal.type === 'token') modalRoot.innerHTML = tokenModal();
    else if (state.modal.type === 'confirm') {
      modalRoot.innerHTML = '<div class="modal-backdrop" data-modal-backdrop="1"><div class="modal" role="alertdialog" aria-modal="true" aria-label="确认操作" style="width:min(460px,100%)">' +
        '<div class="modal-head"><div><h2>确认操作</h2><p>请确认是否继续。</p></div></div>' +
        '<div class="modal-body"><p class="card-sub" style="margin:0;color:var(--text);white-space:pre-wrap">' + esc(state.modal.message) + '</p>' +
        '<div class="form-actions"><button type="button" class="btn ghost" data-action="close-modal">取消</button>' +
        '<button type="button" class="btn danger" data-action="confirm-yes">' + esc(state.modal.confirmLabel || '确认') + '</button></div></div></div></div>';
    }
    else modalRoot.innerHTML = '';
  }

  function askConfirm(message, confirmLabel, onConfirm) {
    state.modal = { type: 'confirm', message: message, confirmLabel: confirmLabel, onConfirm: onConfirm };
    renderModal();
  }

  function openModal(modal) {
    state.modal = modal;
    renderModal();
    var first = modalRoot.querySelector('input[name="name"], input[name="host"]');
    if (first) first.focus();
  }

  function closeModal() {
    state.modal = null;
    renderModal();
  }

  function targetFromForm(form) {
    var body = {
      name: form.elements.name.value.trim(),
      host: form.elements.host.value.trim(),
      port: Number(form.elements.port.value),
      username: form.elements.username.value.trim(),
      authType: form.elements.authType.value,
      tags: form.elements.tags.value.split(',').map(function (v) { return v.trim(); }).filter(Boolean),
      description: form.elements.description.value.trim(),
      enabled: form.elements.enabled.checked,
      allowAnyExec: form.elements.allowAnyExec.checked,
      maxConcurrent: Number(form.elements.maxConcurrent.value),
      execWhitelist: form.elements.execWhitelist.value.split(/\r?\n/).map(function (v) { return v.trim(); }).filter(Boolean),
    };
    var password = form.elements.password.value;
    var privateKey = form.elements.privateKey.value;
    var passphrase = form.elements.passphrase.value;
    if (password !== '') body.password = password;
    if (privateKey.trim() !== '') body.privateKey = privateKey;
    if (passphrase !== '') body.passphrase = passphrase;
    return body;
  }

  async function refreshAll() {
    if (!embedded()) return;
    try {
      var results = await Promise.all([
        bridge('GET', '/admin/overview'),
        bridge('GET', '/admin/targets'),
        bridge('GET', '/admin/tokens'),
        bridge('GET', '/admin/settings'),
        bridge('GET', '/admin/audit?limit=100'),
      ]);
      state.overview = results[0];
      state.targets = results[1].targets || [];
      state.tokens = results[2].tokens || [];
      state.settings = results[3].settings || {};
      state.events = results[4].events || [];
      state.error = '';
    } catch (error) {
      state.error = '无法加载 SSH 网关管理数据：' + errorMessage(error) + '（插件需已启用并运行）';
    }
    render();
  }

  async function action(name, button) {
    var id = button.getAttribute('data-id');
    try {
      if (name === 'new-target') { openModal({ type: 'target', target: null }); return; }
      if (name === 'edit-target') {
        var target = state.targets.find(function (t) { return t.id === id; });
        if (target) openModal({ type: 'target', target: target });
        return;
      }
      if (name === 'close-modal') { closeModal(); return; }
      if (name === 'confirm-yes') {
        var confirmAction = state.modal && state.modal.type === 'confirm' ? state.modal.onConfirm : null;
        closeModal();
        if (!confirmAction) return;
        try { await confirmAction(); } catch (error) { toast(errorMessage(error), 'error'); }
        return;
      }
      if (name === 'reload' || name === 'refresh') { await refreshAll(); return; }
      if (name === 'new-token') { openModal({ type: 'token' }); return; }
      if (name === 'delete-target') {
        askConfirm('删除这个 SSH 目标？活动会话和命令会被终止，此操作不可撤销。', '删除目标', async function () {
          await bridge('DELETE', '/admin/targets/' + encodeURIComponent(id), null);
          toast('SSH 目标已删除');
          await refreshAll();
        });
        return;
      }
      if (name === 'pin-hostkey') {
        var target = state.targets.find(function (t) { return t.id === id; });
        if (!target || !target.hostKey) return;
        askConfirm('将当前观察到的指纹固定为受信任主机密钥？\n' + target.hostKey.fingerprint, '固定指纹', async function () {
          await bridge('POST', '/admin/targets/' + encodeURIComponent(id) + '/hostkey/pin', { fingerprint: target.hostKey.fingerprint });
          toast('主机密钥指纹已固定');
          await refreshAll();
        });
        return;
      }
      if (name === 'reset-hostkey') {
        askConfirm('重置主机密钥指纹？下次连接将重新按 TOFU 记录并信任新指纹。仅在确认服务器重装或密钥轮换时使用。', '重置指纹', async function () {
          await bridge('POST', '/admin/targets/' + encodeURIComponent(id) + '/hostkey/reset', {});
          toast('主机密钥指纹已重置');
          await refreshAll();
        });
        return;
      }
      if (name === 'revoke-token') {
        askConfirm('撤销这个 API Token？撤销立即生效，并会终止关联的活动会话和命令。', '撤销 Token', async function () {
          await bridge('POST', '/admin/tokens/' + encodeURIComponent(id) + '/revoke', {});
          toast('API Token 已撤销');
          await refreshAll();
        });
        return;
      }
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  document.addEventListener('click', function (event) {
    var tab = event.target.closest('[data-tab]');
    if (tab) {
      state.tab = tab.getAttribute('data-tab');
      state.error = '';
      render();
      return;
    }
    var button = event.target.closest('[data-action]');
    if (button) {
      void action(button.getAttribute('data-action'), button);
    }
  });

  document.addEventListener('change', function (event) {
    if (event.target && event.target.name === 'authType') {
      var form = event.target.closest('form');
      if (!form) return;
      var value = event.target.value;
      var panels = form.querySelectorAll('[data-auth-panel]');
      for (var i = 0; i < panels.length; i += 1) {
        panels[i].classList.toggle('hidden', panels[i].getAttribute('data-auth-panel') !== value);
      }
    }
  });

  document.addEventListener('submit', async function (event) {
    var form = event.target;
    if (!form || !form.id) return;
    try {
      if (form.id === 'target-form') {
        event.preventDefault();
        var id = form.getAttribute('data-id');
        var body = targetFromForm(form);
        var submit = form.querySelector('button[type="submit"]');
        if (submit) submit.disabled = true;
        if (id) await bridge('PUT', '/admin/targets/' + encodeURIComponent(id), body);
        else await bridge('POST', '/admin/targets', body);
        closeModal();
        toast(id ? 'SSH 目标已更新' : 'SSH 目标已创建');
        await refreshAll();
        return;
      }
      if (form.id === 'token-form') {
        event.preventDefault();
        var configIds = [];
        var boxes = form.querySelectorAll('input[name="configId"]:checked');
        for (var i = 0; i < boxes.length; i += 1) configIds.push(boxes[i].value);
        var expiryRaw = form.elements.expiresAt.value;
        var expiry = expiryRaw ? new Date(expiryRaw).getTime() : null;
        if (expiry !== null && !Number.isFinite(expiry)) throw new Error('有效期格式不合法');
        var payload = {
          name: form.elements.name.value.trim(),
          configIds: configIds,
          permissions: { connect: form.elements.permConnect.checked, exec: form.elements.permExec.checked },
          rateLimit: { maxRequests: Number(form.elements.rateMax.value), windowSeconds: Number(form.elements.rateWindow.value) },
          maxConcurrent: Number(form.elements.maxConcurrent.value),
          expiresAt: expiry,
        };
        var submitButton = form.querySelector('button[type="submit"]');
        if (submitButton) submitButton.disabled = true;
        var result = await bridge('POST', '/admin/tokens', payload);
        state.generated = result.secret;
        secretValue.value = result.secret;
        secretPanel.classList.remove('hidden');
        closeModal();
        toast('API Token 已生成，请立即保存明文');
        await refreshAll();
        return;
      }
      if (form.id === 'settings-form') {
        event.preventDefault();
        var payloadSettings = {
          idleTimeoutMs: millis(form.elements.idleTimeoutSec.value),
          maxSessionDurationMs: millis(form.elements.maxSessionDurationSec.value),
          execTimeoutMs: millis(form.elements.execTimeoutSec.value),
          connectTimeoutMs: millis(form.elements.connectTimeoutSec.value),
          maxConcurrent: Number(form.elements.maxConcurrent.value),
          maxExecOutputBytes: Math.round(Number(form.elements.maxExecOutputKB.value) * 1024),
          ticketTtlMs: millis(form.elements.ticketTtlSec.value),
          tokenRateLimitMax: Number(form.elements.tokenRateLimitMax.value),
          tokenRateLimitWindowSeconds: Number(form.elements.tokenRateLimitWindowSec.value),
          tokenMaxConcurrent: Number(form.elements.tokenMaxConcurrent.value),
          protectedHosts: form.elements.protectedHosts.value.split(/\r?\n/).map(function (v) { return v.trim(); }).filter(Boolean),
        };
        var settingsButton = form.querySelector('button[type="submit"]');
        if (settingsButton) settingsButton.disabled = true;
        await bridge('PUT', '/admin/settings', payloadSettings);
        toast('资源与安全设置已保存');
        await refreshAll();
        return;
      }
    } catch (error) {
      toast(errorMessage(error), 'error');
      var button = form.querySelector('button[type="submit"]');
      if (button) button.disabled = false;
    }
  });

  document.getElementById('copy-secret').addEventListener('click', async function () {
    if (!secretValue.value) return;
    try {
      await navigator.clipboard.writeText(secretValue.value);
      toast('已复制到剪贴板');
    } catch (error) {
      secretValue.select();
      toast('无法自动复制，请手动选择并复制');
    }
  });

  document.getElementById('hide-secret').addEventListener('click', function () {
    state.generated = null;
    secretValue.value = '';
    secretPanel.classList.add('hidden');
  });

  document.getElementById('refresh-button').addEventListener('click', function () { void refreshAll(); });

  window.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && state.modal) closeModal();
  });

  if (!embedded()) {
    warningEl.classList.remove('hidden');
    content.innerHTML = '<div class="empty">请回到 CloudBox 管理端，在「插件」页面点击 SSH 网关的配置按钮。</div>';
    return;
  }

  setInterval(function () {
    if (state.tab === 'audit' && !state.modal) {
      bridge('GET', '/admin/audit?limit=100').then(function (result) {
        state.events = result.events || [];
        if (state.tab === 'audit') render();
      }).catch(function () {});
    }
  }, 15000);

  void refreshAll();
})();
