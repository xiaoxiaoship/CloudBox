import { useMemo, useState } from 'react';
import type { LowLevelSecurity } from '../../../src/shared/lowLevelSecurity.ts';
import { DEFAULT_LOW_LEVEL_SECURITY } from '../../../src/shared/lowLevelSecurity.ts';
import { parsePolicy } from './SecurityPolicyPanel.tsx';
import { ConfirmDialog, Modal } from './Dialog.tsx';
import { SettingsIcon } from './Icons.tsx';
import { autoT } from '../i18n';

type NumericKey = {
  [K in keyof LowLevelSecurity]: LowLevelSecurity[K] extends number ? K : never;
}[keyof LowLevelSecurity];

interface Props {
  value: LowLevelSecurity;
  policyRaw: string;
  onChange: (value: LowLevelSecurity) => void;
  onSave?: (value: LowLevelSecurity) => Promise<void>;
  embedded?: boolean;
}

const SECTIONS: Array<{
  title: string;
  hint: string;
  fields: Array<{ key: NumericKey; label: string; unit?: string; step?: number; min?: number; max?: number }>;
}> = [
  {
    title: '基础防护',
    hint: '这些限制在 WAF 策略之前执行；数值过小会先于策略拦截正常请求。',
    fields: [
      { key: 'apiRateLimit', label: '全局 API 限流', unit: '次/分钟' },
      { key: 'uploadRateLimit', label: '上传限流', unit: '次/分钟' },
      { key: 'shareRateLimit', label: '分享创建限流', unit: '次/分钟' },
      { key: 'shareDownloadRateLimit', label: '分享下载限流', unit: '次/分钟' },
      { key: 'extractRateLimit', label: '解压限流', unit: '次/分钟' },
      { key: 'compressRateLimit', label: '压缩限流', unit: '次/分钟' },
      { key: 'scanRateLimit', label: '查杀限流', unit: '次/分钟' },
      { key: 'registrationLimit', label: 'IP 注册限制', unit: '次/小时' },
    ],
  },
  {
    title: 'IO 与资源',
    hint: '按文件、并发、上传、分享、解压、压缩、预览、访客分组；修改后新请求立即生效。',
    fields: [
      { key: 'maxFileBytes', label: '单文件上传上限', unit: '字节' },
      { key: 'maxAvatarBytes', label: '头像上传上限', unit: '字节', min: 1024, max: 5 * 1024 * 1024 },
      { key: 'maxAdminBackgroundBytes', label: '管理端背景图片上限', unit: '字节', min: 64 * 1024, max: 20 * 1024 * 1024 },
      { key: 'maxAdminFontBytes', label: '管理端字体文件上限', unit: '字节', min: 64 * 1024, max: 30 * 1024 * 1024 },
      { key: 'maxListEntries', label: '文件列表上限', unit: '项' },
      { key: 'maxBatchPaths', label: '删除批量上限', unit: '个', min: 1, max: 10_000 },
      { key: 'maxTransferPaths', label: '移动/复制批量上限', unit: '个', min: 1, max: 10_000 },
      { key: 'maxTextPreviewBytes', label: '文本预览上限', unit: '字节' },
      { key: 'maxLogSizeMB', label: '软件日志保存上限', unit: 'MB' },
      { key: 'maxConcurrentExtractions', label: '解压并发', unit: '个' },
      { key: 'maxConcurrentScans', label: '查杀并发', unit: '个' },
      { key: 'maxScanFolderFiles', label: '文件夹查杀最大文件数', unit: '个', min: 1, max: 100_000 },
      { key: 'compressConcurrent', label: '压缩并发', unit: '个' },
      { key: 'maxConcurrentHeavyPreviews', label: '重度预览全局并发', unit: '个' },
      { key: 'maxConcurrentPreviewsPerUser', label: '单用户预览并发', unit: '个' },
      { key: 'uploadQueueConcurrency', label: '前端并发上传数', unit: '个' },
      { key: 'uploadDrainBytes', label: '上传排水上限', unit: '字节' },
      { key: 'shareMaxSeconds', label: '分享有效期上限', unit: '秒', min: 30, max: 7_200 },
      { key: 'extractMaxFiles', label: '解压最大文件数', unit: '个', max: 100_000 },
      { key: 'extractTotalBytes', label: '解压后总大小上限', unit: '字节', max: 1024 ** 4 },
      { key: 'extractEntryBytes', label: '解压单文件上限', unit: '字节', max: 1024 ** 4 },
      { key: 'extractCompressionRatio', label: '解压压缩比上限', unit: '倍', max: 10_000 },
      { key: 'extractTimeoutSeconds', label: '解压超时', unit: '秒', min: 10, max: 3_600 },
      { key: 'compressMaxFiles', label: '压缩最大文件数', unit: '个', max: 100_000 },
      { key: 'compressMaxBytes', label: '压缩源文件总大小', unit: '字节', max: 1024 ** 4 },
      { key: 'compressTimeoutSeconds', label: '压缩超时', unit: '秒', min: 10, max: 3_600 },
      { key: 'downloadUrlMaxLength', label: '单条下载 URL 最大长度', unit: '字符', min: 1_024, max: 512 * 1024 },
      { key: 'downloadTrackerLimit', label: '磁力链接 Tracker 上限', unit: '个', min: 1, max: 100 },
      { key: 'downloadMaxUploadLimit', label: '单任务上传限速', unit: '字节/秒', min: 0, max: 100 * 1024 ** 2 },
      { key: 'downloadSeedRatio', label: '做种分享率上限', unit: '倍', min: 0, max: 10, step: 0.1 },
      { key: 'downloadPeerBanUploadLimit', label: '防吸血上传阈值', unit: '字节/秒', min: 0, max: 100 * 1024 ** 2 },
      { key: 'downloadPeerBanSeconds', label: '防吸血持续时间', unit: '秒', min: 10, max: 600 },
      { key: 'downloadMaxOverallDownloadLimit', label: 'BT/HTTP 全局下载限速', unit: '字节/秒', min: 64 * 1024 },
      { key: 'downloadMaxOverallUploadLimit', label: 'BT 全局上行限速', unit: '字节/秒', min: 64 * 1024 },
      { key: 'downloadConcurrent', label: '最大同时下载任务数', unit: '个', max: 100 },
      { key: 'downloadMaxConnectionsPerServer', label: '单任务最大连接数', unit: '个', max: 16 },
      { key: 'downloadBtMaxPeers', label: '单任务最大 Peer 数', unit: '个', max: 500 },
      { key: 'downloadTimeoutSeconds', label: '离线下载最大运行时间', unit: '秒', min: 3_600, max: 7_776_000 },
      { key: 'downloadRpcTimeoutSeconds', label: 'aria2 RPC 超时', unit: '秒', min: 10, max: 600 },
      { key: 'downloadBtMetadataTimeoutSeconds', label: 'BT metadata 等待', unit: '秒', min: 600, max: 604_800 },
      { key: 'downloadPeersTimeoutSeconds', label: 'BT peers 查询超时', unit: '秒', min: 5, max: 600 },
      { key: 'archivePreviewMaxEntries', label: '压缩包预览最大条目', unit: '个', max: 100_000 },
      { key: 'archivePreviewMaxBytes', label: '压缩包预览总大小', unit: '字节', max: 1024 ** 4 },
      { key: 'archivePreviewTimeoutSeconds', label: '压缩包预览超时', unit: '秒', min: 5, max: 600 },
      { key: 'guestMaxConcurrent', label: '单账号同时访客数', unit: '个', max: 100 },
      { key: 'guestLinkTtlHours', label: '访客链接有效期', unit: '小时', min: 0, max: 168 },
      { key: 'webdavTokenTtlHours', label: 'WebDAV 令牌有效期（0=不限）', unit: '小时', min: 0, max: 168 },
      { key: 'clamavMaxBytes', label: '本地 ClamAV 大小上限', unit: '字节' },
      { key: 'clamavTimeoutSeconds', label: '本地 ClamAV 超时', unit: '秒' },
    ],
  },
  {
    title: '硬件告警',
    hint: '按最近 60 秒平均占用计算；CPU、内存或磁盘活动达到阈值并持续指定时间后，发送设备硬件告警邮件。',
    fields: [
      { key: 'hardwareAlertCpuPercent', label: 'CPU 告警阈值', unit: '%', min: 1, max: 100 },
      { key: 'hardwareAlertMemoryPercent', label: '内存告警阈值', unit: '%', min: 1, max: 100 },
      { key: 'hardwareAlertDiskPercent', label: '磁盘活动告警阈值', unit: '%', min: 1, max: 100 },
      { key: 'hardwareAlertDurationSeconds', label: '告警持续时间', unit: '秒', min: 10, max: 86_400 },
    ],
  },
  {
    title: '插件包限制',
    hint: '导入前只读取 manifest.json；非插件 ZIP 不再解压。合法插件仍受压缩包大小、条目数、解压总量、单文件和压缩比限制。',
    fields: [
      { key: 'pluginPackageBytes', label: '插件 ZIP 压缩包上限', unit: '字节', max: 100 * 1024 * 1024 },
      { key: 'pluginPackageEntries', label: '插件 ZIP 条目数', unit: '个', max: 10_000 },
      { key: 'pluginUncompressedBytes', label: '插件解压后总大小', unit: '字节', max: 512 * 1024 * 1024 },
      { key: 'pluginEntryBytes', label: '插件单文件解压上限', unit: '字节', max: 128 * 1024 * 1024 },
      { key: 'pluginCompressionRatio', label: '插件压缩比上限', unit: '倍', max: 1_000 },
    ],
  },
  {
    title: '生命周期与网络',
    hint: '部分网络参数在下次启动服务时生效；TLS 最低版本只允许 TLS 1.2/1.3。',
    fields: [
      { key: 'sessionTtlHours', label: 'Session 有效期', unit: '小时' },
      { key: 'adminSessionTtlHours', label: '管理端 Session 有效期', unit: '小时', min: 1, max: 168 },
      { key: 'adminInitTokenTtlHours', label: '初始化 token 有效期', unit: '小时', min: 1, max: 168 },
      { key: 'onlineWindowSeconds', label: '在线判定窗口', unit: '秒' },
      { key: 'taskRetentionHours', label: '任务队列终态自动清理时长', unit: '小时', min: 1, max: 720 },
      { key: 'trafficRetentionDays', label: '每日流量保留天数（0=永久）', unit: '天', min: 0, max: 36500 },
      { key: 'auditRetentionDays', label: '审计日志保留天数（0=永久）', unit: '天', min: 0, max: 36500 },
      { key: 'proxyTimeoutMs', label: 'PROXY 等待超时', unit: '毫秒' },
      { key: 'frpHealthTimeoutSeconds', label: 'frp 健康检查超时', unit: '秒' },
      { key: 'frpHealthIntervalSeconds', label: 'frp 健康检查间隔', unit: '秒' },
      { key: 'headersTimeoutMs', label: 'HTTP headers 超时', unit: '毫秒' },
      { key: 'requestTimeoutMs', label: 'HTTP request 超时', unit: '毫秒' },
    ],
  },
  {
    title: '插件与 IPC',
    hint: '插件进程超时；不会放宽插件沙箱边界。',
    fields: [
      { key: 'pluginStartTimeoutMs', label: '插件启动超时', unit: '毫秒' },
      { key: 'pluginRequestTimeoutMs', label: '插件请求超时', unit: '毫秒' },
    ],
  },
];

const RED_LINES = [
  'safePath 路径安全与符号链接/Junction 拒绝',
  'CSRF 双提交校验',
  '密码策略与 scrypt 参数',
  '解压路径安全、配额与失败清理',
  'JSON 请求体 1MB 上限',
  'Cookie HttpOnly 与 HTTPS Secure',
];

export function LowLevelSecurityPanel({ value, policyRaw, onChange, onSave, embedded = false }: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<LowLevelSecurity>(value);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const conflict = useMemo(() => {
    const policy = parsePolicy(policyRaw);
    const apiRule = policy.rules.find((rule) => rule.feature === 'apiFlood');
    const registrationRule = policy.rules.find((rule) => rule.feature === 'registrationLimit');
    const messages: string[] = [];
    if (apiRule && Number(apiRule.config.threshold ?? 0) > draft.apiRateLimit) {
      messages.push(`API 泛洪阈值 ${apiRule.config.threshold} 次/分钟高于底层 ${draft.apiRateLimit} 次/分钟，底层会先返回 429。`);
    }
    if (registrationRule && Number(registrationRule.config.threshold ?? 0) > draft.registrationLimit) {
      messages.push(`注册策略阈值高于底层 IP 注册限制，底层会先拦截。`);
    }
    return messages;
  }, [draft, policyRaw]);

  const openEditor = (): void => {
    setDraft(value);
    setConfirmOpen(false);
    setEditorOpen(true);
  };

  const update = (key: NumericKey, raw: string): void => {
    const parsed = Number(raw);
    setDraft((current) => ({ ...current, [key]: Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : current[key] }));
  };

  return (
    <>
      {embedded ? (
        <div className="flex justify-end">
          <button type="button" onClick={() => setConfirmOpen(true)} className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500">
            查看并调整
          </button>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-neutral-900/60 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <SettingsIcon className="mt-0.5 h-5 w-5 text-indigo-400" />
              <div>
                <h2 className="text-sm font-semibold text-slate-100">底层安全控制</h2>
                <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
                  这些是独立于 WAF 策略引擎的物理限制。默认全开，不建议修改；改小可能让底层限制先于策略拦截合法请求。
                </p>
              </div>
            </div>
            <button type="button" onClick={() => setConfirmOpen(true)} className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500">
              查看并调整
            </button>
          </div>
          {conflict.length > 0 ? (
            <div className="mt-3 rounded-lg border border-amber-700/60 bg-amber-950/30 px-3 py-2 text-xs leading-5 text-amber-200">
              {conflict.map((message) => <p key={message}>{message}</p>)}
            </div>
          ) : null}
        </div>
      )}

      {confirmOpen ? (
        <ConfirmDialog
          title="确认进入底层安全控制？"
          description={<div className="space-y-2"><p>底层限制先于 WAF 策略执行，修改后可能导致正常用户被限流、上传失败或插件无法启动。</p><p className="font-semibold text-rose-300">除非明确知道影响，否则请保持默认值。</p></div>}
          confirmLabel="我已了解，继续"
          danger
          onClose={() => setConfirmOpen(false)}
          onConfirm={async () => { openEditor(); }}
        />
      ) : null}

      {editorOpen ? (
        <Modal
          title="底层安全控制"
          description="修改后需要点击“保存底层安全设置”生效；网络与插件超时在下次服务/插件启动时完全生效。"
          width="lg"
          onClose={() => setEditorOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setDraft({ ...DEFAULT_LOW_LEVEL_SECURITY })} className="rounded-lg border border-amber-700 px-4 py-2 text-sm text-amber-200 transition hover:bg-amber-950/40">恢复底层默认</button>
              <button type="button" onClick={() => setEditorOpen(false)} className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 transition hover:bg-neutral-800">取消</button>
              <button type="button" disabled={saving} onClick={async () => {
                const next = { ...draft };
                onChange(next);
                if (onSave) {
                  setSaving(true);
                  setSaveError(null);
                  try {
                    await onSave(next);
                    setEditorOpen(false);
                  } catch (error) {
                    setSaveError(error instanceof Error ? error.message : String(error));
                  } finally {
                    setSaving(false);
                  }
                } else {
                  setEditorOpen(false);
                }
              }} className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-500 disabled:opacity-60">{saving ? '保存中…' : '保存并应用'}</button>
            </>
          }
        >
          {saveError ? <div className="mb-4 rounded-lg border border-rose-800 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">{saveError}</div> : null}
          <div className="mb-4 rounded-xl border border-rose-800/60 bg-rose-950/30 px-3 py-2 text-xs leading-5 text-rose-200">
            红色警告：这些参数没有 WAF 的策略预览、计数或自动恢复能力。请逐项确认后再保存。
          </div>
          <div className="space-y-6">
            {SECTIONS.map((section) => (
              <section key={section.title}>
                <h3 className="text-sm font-semibold text-slate-100">{autoT(section.title)}</h3>
                <p className="mt-1 text-[11px] leading-4 text-slate-500">{autoT(section.hint)}</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {section.fields.map((field) => (
                    <label key={field.key} className="text-[11px] text-slate-400">
                      {autoT(field.label)}{field.unit ? <span className="ml-1 text-slate-600">（{autoT(field.unit)}）</span> : null}
                      <input type="number" min={field.min ?? 1} max={field.max} step={field.step ?? 1} value={draft[field.key]} onChange={(event) => update(field.key, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-neutral-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-rose-500" />
                    </label>
                  ))}
                  {section.title === '生命周期与网络' ? (
                    <label className="text-[11px] text-slate-400">
                      TLS 最低版本
                      <select value={draft.tlsMinVersion} onChange={(event) => setDraft((current) => ({ ...current, tlsMinVersion: event.target.value as LowLevelSecurity['tlsMinVersion'] }))} className="mt-1 w-full rounded-lg border border-slate-700 bg-neutral-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-rose-500">
                        <option value="TLSv1.2">TLS 1.2</option>
                        <option value="TLSv1.3">TLS 1.3</option>
                      </select>
                    </label>
                  ) : null}
                </div>
              </section>
            ))}
          </div>

          <section className="mt-6 rounded-xl border border-slate-700 bg-neutral-950/70 p-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-300">死守红线（仅展示，不可调整）</h3>
            <ul className="mt-2 grid gap-1 text-[11px] leading-5 text-slate-500 sm:grid-cols-2">
              {RED_LINES.map((line) => <li key={line}>• {autoT(line)}</li>)}
            </ul>
          </section>
        </Modal>
      ) : null}
    </>
  );
}
