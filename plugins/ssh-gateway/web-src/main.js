import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

const API_BASE = '/api/plugins/ssh-gateway';
const WS_PATH = '/api/plugins/ssh-gateway/ws';
const EMPTY_TERMINAL = {
  background: '#030b16',
  foreground: '#dbeafe',
  cursor: '#5eead4',
  cursorAccent: '#030b16',
  selectionBackground: '#1e3a5f',
};
const LIGHT_TERMINAL = {
  background: '#fbfdff',
  foreground: '#0f172a',
  cursor: '#0f766e',
  cursorAccent: '#ffffff',
  selectionBackground: '#bfdbfe',
};

const state = {
  token: null,
  user: null,
  appearance: null,
  targets: [],
  connected: false,
  ws: null,
  sessionId: null,
  errorShown: false,
};

const elements = {
  root: document.documentElement,
  who: document.getElementById('who'),
  select: document.getElementById('target-select'),
  connect: document.getElementById('connect-button'),
  disconnect: document.getElementById('disconnect-button'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  targetMeta: document.getElementById('target-meta'),
  empty: document.getElementById('empty-state'),
  info: document.getElementById('session-info'),
  terminalShell: document.getElementById('terminal-shell'),
};

const terminal = new Terminal({
  cursorBlink: true,
  convertEol: false,
  scrollback: 5000,
  fontFamily: 'ui-monospace, SFMono-Regular, "Cascadia Mono", "Cascadia Code", Consolas, "Liberation Mono", Menlo, monospace',
  fontSize: window.innerWidth < 640 ? 12 : 13,
  lineHeight: 1.15,
  allowTransparency: false,
  theme: EMPTY_TERMINAL,
  screenReaderMode: false,
});
const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);
terminal.open(document.getElementById('terminal'));

function setStatus(kind, text) {
  elements.statusDot.className = `status-dot${kind ? ` ${kind}` : ''}`;
  elements.statusText.textContent = text;
}

function setBusy(busy, connected = state.connected) {
  elements.connect.disabled = busy || connected || state.token === null || state.targets.length === 0;
  elements.disconnect.disabled = !connected;
  elements.connect.textContent = busy ? '连接中…' : '连接';
}

function showEmpty(show) {
  elements.empty.classList.toggle('hidden', !show);
}

function setWho() {
  if (!state.user) {
    elements.who.textContent = '等待 CloudBox 身份…';
    return;
  }
  elements.who.textContent = `CloudBox 用户 · ${state.user.username || '已登录'}`;
}

function selectedTarget() {
  return state.targets.find((target) => target.id === elements.select.value) || null;
}

function updateTargetMeta() {
  const target = selectedTarget();
  if (!target) {
    elements.targetMeta.textContent = '';
    return;
  }
  const tags = Array.isArray(target.tags) && target.tags.length > 0 ? ` · ${target.tags.join(' / ')}` : '';
  elements.targetMeta.textContent = `${target.name}${tags}`;
}

function applyAppearance() {
  const appearance = state.appearance || {};
  const theme = appearance.theme === 'light' ? 'light' : 'dark';
  elements.root.dataset.theme = theme;
  const accent = theme === 'light'
    ? (appearance.accentColorLight || appearance.accentColorDark || '#0f766e')
    : (appearance.accentColorDark || appearance.accentColorLight || '#2dd4bf');
  if (typeof accent === 'string' && /^#[0-9a-f]{3,8}$/i.test(accent)) {
    elements.root.style.setProperty('--accent', accent);
  }
  terminal.options.theme = theme === 'light' ? LIGHT_TERMINAL : EMPTY_TERMINAL;
  terminal.options.fontSize = window.innerWidth < 640 ? 12 : 13;
  fitTerminal();
}

function fitTerminal() {
  try {
    fitAddon.fit();
  } catch {
    // The hidden/zero-size iframe can report a transient invalid geometry.
  }
}

function sendControl(message) {
  const ws = state.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(message));
}

function sendResize() {
  if (!state.connected) return;
  sendControl({ type: 'resize', cols: terminal.cols, rows: terminal.rows });
}

function resetConnectionUi() {
  state.connected = false;
  state.ws = null;
  state.sessionId = null;
  state.errorShown = false;
  setBusy(false, false);
}

function handleSocketExit(message) {
  if (typeof message.exitCode === 'number') {
    elements.info.textContent = `上次退出码：${message.exitCode}${message.errorCode ? ` · ${message.errorCode}` : ''}`;
  } else if (message.errorCode) {
    elements.info.textContent = message.errorCode;
  }
}

function handleSocketMessage(event) {
  let message;
  try {
    message = JSON.parse(event.data);
  } catch {
    return;
  }
  if (!message || typeof message !== 'object') return;
  if (message.type === 'output' && typeof message.data === 'string') {
    terminal.write(message.data);
    return;
  }
  if (message.type === 'ready') {
    state.connected = true;
    state.sessionId = message.sessionId || null;
    state.errorShown = false;
    elements.info.textContent = message.sessionId ? `会话 ${message.sessionId}` : '已连接';
    setStatus('connected', '已连接');
    setBusy(false, true);
    showEmpty(false);
    fitTerminal();
    sendResize();
    terminal.focus();
    return;
  }
  if (message.type === 'error') {
    state.errorShown = true;
    const text = typeof message.message === 'string' ? message.message : 'SSH 会话出错';
    setStatus('error', text);
    elements.info.textContent = message.code ? `${message.code} · ${text}` : text;
    return;
  }
  if (message.type === 'exit') {
    handleSocketExit(message);
  }
}

async function api(path, options = {}) {
  if (!state.token) throw Object.assign(new Error('等待 CloudBox 登录状态'), { code: 'NO_SESSION' });
  const method = options.method || 'GET';
  const headers = { 'x-auth-token': state.token };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    credentials: 'omit',
    cache: 'no-store',
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data && typeof data.message === 'string' ? data.message : `请求失败（HTTP ${response.status}）`);
    error.code = data && typeof data.code === 'string' ? data.code : `HTTP_${response.status}`;
    error.status = response.status;
    throw error;
  }
  return data;
}

async function loadTargets() {
  if (!state.token) return;
  elements.select.disabled = true;
  elements.connect.disabled = true;
  setStatus('connecting', '正在加载目标…');
  try {
    const data = await api('/targets');
    state.targets = Array.isArray(data.targets) ? data.targets : [];
    const previous = elements.select.value;
    elements.select.innerHTML = '';
    if (state.targets.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '暂无启用的 SSH 目标';
      elements.select.appendChild(option);
      showEmpty(true);
      setStatus('', '暂无可用目标');
      elements.targetMeta.textContent = '';
      elements.connect.disabled = true;
      return;
    }
    for (const target of state.targets) {
      const option = document.createElement('option');
      option.value = target.id;
      option.textContent = target.name;
      elements.select.appendChild(option);
    }
    if (state.targets.some((target) => target.id === previous)) elements.select.value = previous;
    elements.select.disabled = state.connected;
    elements.connect.disabled = state.connected;
    updateTargetMeta();
    showEmpty(!state.connected);
    setStatus('', state.connected ? '已连接' : '就绪');
  } catch (error) {
    state.targets = [];
    elements.select.innerHTML = '<option value="">无法加载目标</option>';
    elements.select.disabled = true;
    elements.connect.disabled = true;
    showEmpty(true);
    setStatus('error', error.message || '加载目标失败');
    if (error.code === 'UNAUTHORIZED') {
      elements.who.textContent = '登录状态不可用，请重新打开 SSH 网关';
    }
  }
}

async function connect() {
  const target = selectedTarget();
  if (!target || !state.token || state.connected || state.ws) return;
  state.errorShown = false;
  setBusy(true, false);
  setStatus('connecting', '正在申请一次性终端票据…');
  showEmpty(true);
  elements.select.disabled = true;
  try {
    // The CloudBox session/slot token stays in this POST; only a one-time,
    // short-lived ticket is placed in the WebSocket URL.
    const ticket = await api('/connect', { method: 'POST', body: { configId: target.id } });
    if (!ticket || typeof ticket.ticket !== 'string') throw new Error('服务器没有返回 WebSocket ticket');
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const path = typeof ticket.wsPath === 'string' && ticket.wsPath.startsWith('/api/plugins/ssh-gateway/') ? ticket.wsPath : WS_PATH;
    const url = `${scheme}//${window.location.host}${path}?ticket=${encodeURIComponent(ticket.ticket)}`;
    const ws = new WebSocket(url);
    state.ws = ws;
    setStatus('connecting', '正在建立终端连接…');
    ws.onopen = () => {
      if (state.ws !== ws) return;
      setStatus('connecting', '正在认证并连接 SSH 目标…');
      sendControl({ type: 'resize', cols: terminal.cols, rows: terminal.rows });
    };
    ws.onmessage = (event) => {
      if (state.ws === ws) handleSocketMessage(event);
    };
    ws.onerror = () => {
      if (state.ws !== ws) return;
      setStatus('error', '终端连接发生错误');
    };
    ws.onclose = (event) => {
      if (state.ws !== ws) return;
      const wasConnected = state.connected;
      resetConnectionUi();
      elements.select.disabled = false;
      showEmpty(true);
      if (!wasConnected && !state.errorShown) {
        const reason = event.reason ? `（${event.reason}）` : '';
        setStatus('error', `连接失败或已被拒绝${reason}`);
        if (!elements.info.textContent.startsWith('会话')) elements.info.textContent = `WebSocket ${event.code || ''} 已关闭`;
      } else if (wasConnected && !state.errorShown) {
        setStatus('', '连接已断开');
      }
      setBusy(false, false);
      fitTerminal();
    };
  } catch (error) {
    state.ws = null;
    resetConnectionUi();
    elements.select.disabled = false;
    setStatus('error', error.message || '连接失败');
    showEmpty(true);
    setBusy(false, false);
  }
}

function disconnect() {
  const ws = state.ws;
  if (!ws) return;
  elements.disconnect.disabled = true;
  elements.connect.disabled = true;
  setStatus('connecting', '正在断开…');
  try {
    ws.close(1000, 'user_disconnect');
  } catch {
    // onclose handles the final UI state.
  }
}

terminal.onData((data) => {
  if (!state.connected) return;
  sendControl({ type: 'input', data });
});

terminal.onResize(() => {
  sendResize();
});

const resizeObserver = new ResizeObserver(() => {
  fitTerminal();
});
resizeObserver.observe(elements.terminalShell);
window.addEventListener('resize', fitTerminal);
window.addEventListener('orientationchange', () => window.setTimeout(fitTerminal, 120));

elements.connect.addEventListener('click', () => { void connect(); });
elements.disconnect.addEventListener('click', disconnect);
elements.select.addEventListener('change', () => {
  updateTargetMeta();
  elements.select.blur();
});

function handleCloudboxMessage(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'cloudbox:init') {
    const tokenChanged = typeof message.token === 'string' && message.token !== state.token;
    if (typeof message.token === 'string') state.token = message.token;
    if (message.user && typeof message.user === 'object') state.user = message.user;
    if (message.appearance && typeof message.appearance === 'object') state.appearance = message.appearance;
    setWho();
    applyAppearance();
    if (state.token) {
      if (tokenChanged || state.targets.length === 0) void loadTargets();
      else {
        elements.connect.disabled = state.connected || state.targets.length === 0;
      }
    }
    return;
  }
  if (message.type === 'cloudbox:appearance' && message.appearance && typeof message.appearance === 'object') {
    state.appearance = message.appearance;
    applyAppearance();
  }
}

window.addEventListener('message', (event) => {
  if (event && event.data && typeof event.data.type === 'string' && event.data.type.startsWith('cloudbox:')) {
    handleCloudboxMessage(event.data);
  }
});

for (const message of window.__cloudboxBuffer || []) handleCloudboxMessage(message);

setBusy(false, false);
setWho();
applyAppearance();
window.setTimeout(() => {
  if (!state.token) {
    setStatus('', '等待 CloudBox 注入登录身份…');
    elements.info.textContent = '请从 CloudBox 右侧插件入口打开本页面';
  }
}, 2500);
