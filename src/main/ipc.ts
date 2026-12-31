import { createReadStream, createWriteStream, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import { z } from 'zod';
import { clampLowLevelSecurity, type LowLevelSecurity } from '../shared/lowLevelSecurity.ts';
import { PathSecurityError } from '../core/security/safePath.ts';
import { ADMIN_ERROR, AdminError, type ManagedUser } from '../core/services/admin/adminUserService.ts';
import { buildAdminSettings } from '../core/services/admin/adminSettingsService.ts';
import { AdminPersonalizationService } from '../core/services/admin/adminPersonalizationService.ts';
import { isValidBaseDomain, normalizeBaseDomain } from '../core/services/hostingService.ts';
import { AuthError } from '../core/services/authService.ts';
import { FileServiceError } from '../core/services/fileService.ts';
import { toSessionUser, type PublicUser } from '../core/types/models.ts';
import {
  IPC,
  type AdminStatus,
  type FrpStatus,
  type Result,
  type ServerStatus,
} from '../shared/ipcTypes.ts';
import type { MainContext } from './context.ts';
import { CaError } from './caManager.ts';
import { changeDirectory } from './directoryMigration.ts';
import { FrpError } from './frpService.ts';
import { DdnsError } from '../core/services/ddnsService.ts';
import { AdminDdnsService } from '../core/services/admin/adminDdnsService.ts';
import type { DdnsConfigInput, DdnsStatus } from '../shared/ipcTypes.ts';
import { SERVER_ERROR, ServerError, isPortAvailable } from './serverController.ts';
import { TlsError } from './tlsManager.ts';
import { getRecentLogs } from '../shared/logger.ts';
import { clearAdminLogs } from '../core/services/admin/adminLogService.ts';
import { applyLoginItem, isInstalledBuild } from './loginItem.ts';
import { clearResourceCache } from '../core/services/cacheCleanupService.ts';
import { clearLimitedIp, listLimitedIps, resetLimitedIps } from '../server/middleware/rateLimit.ts';

export interface IpcContext extends MainContext {
  getWindow: () => BrowserWindow | null;
}

type Handler<TInput, TOutput> = (
  input: TInput,
  context: IpcContext,
) => Promise<TOutput> | TOutput;

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(1_024),
});

const setupSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(8).max(128),
});

const createUserSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(8).max(128),
  quotaBytes: z
    .number()
    .int()
    .min(0)
    .max(1024 ** 5)
    .nullable(),
});

const setQuotaSchema = z.object({
  userId: z.number().int().positive(),
  quotaBytes: z
    .number()
    .int()
    .min(0)
    .max(1024 ** 5)
    .nullable(),
});

const resetPasswordSchema = z.object({
  userId: z.number().int().positive(),
  newPassword: z.string().min(8).max(128),
});

const setStatusSchema = z.object({
  userId: z.number().int().positive(),
  status: z.enum(['active', 'disabled']),
});

const removeUserSchema = z.object({
  userId: z.number().int().positive(),
  deleteFiles: z.boolean(),
});

const onlineSchema = z.object({ enabled: z.boolean() });
const portSchema = z.object({ port: z.number().int().min(1024).max(65_535) });
const applyNetworkSchema = z.object({
  protocol: z.enum(['http', 'https']),
  port: z.number().int().min(1024).max(65_535),
  mtlsEnabled: z.boolean().optional(),
});
const certificateKindSchema = z.object({ kind: z.enum(['cert', 'key']) });
const directoryKindSchema = z.object({ kind: z.enum(['data', 'storage', 'plugins']) });
const changeDirectorySchema = z.object({
  kind: z.enum(['data', 'storage', 'plugins']),
  targetPath: z.string().min(1),
  migrate: z.boolean(),
  deleteOld: z.boolean().default(false),
});
const publicRegistrationSchema = z.object({ enabled: z.boolean() });
const featurePermissionsSchema = z.object({
  allowUserPreviewImage: z.boolean(),
  allowUserPreviewVideo: z.boolean(),
  allowUserPreviewPdf: z.boolean(),
  allowUserPreviewOffice: z.boolean(),
  allowUserExtract: z.boolean(),
  allowUserScan: z.boolean(),
  allowUserCompress: z.boolean(),
  allowUserDownload: z.boolean(),
  allowUserBt: z.boolean(),
  allowUserDirectShare: z.boolean(),
  allowUserArchivePreview: z.boolean(),
  allowGuestMode: z.boolean(),
  allowUserWebdav: z.boolean(),
  allowUserCertificate: z.boolean(),
});
const scanConfigSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['api', 'local']),
  apiKey: z.string().max(256),
  localPath: z.string().max(500),
});
const aiConfigSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['admin', 'user']),
  baseUrl: z.string().max(500),
  apiKey: z.string().max(2000).optional(),
  model: z.string().max(200),
  dailyLimit: z.number().int().min(1).max(10_000),
});
const mailConfigSchema = z.object({
  enabled: z.boolean(),
  host: z.string().max(255),
  port: z.number().int().min(1).max(65_535),
  secure: z.boolean(),
  user: z.string().max(255),
  pass: z.string().max(2000).optional(),
  from: z.string().max(255),
  to: z.string().max(500),
  eventUserRegistered: z.boolean(),
  eventSecurityAlert: z.boolean(),
  eventSecurityLimit: z.boolean(),
  eventResourceAlert: z.boolean(),
  eventSystemError: z.boolean(),
});
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(1_024, '当前密码过长'),
  newPassword: z.string().min(8, '新密码至少需要 8 位').max(128, '新密码过长'),
});
const frpConfigSchema = z.object({
  serverAddr: z.string().max(255),
  serverPort: z.number().int().min(1).max(65_535),
  remotePort: z.number().int().min(0).max(65_535),
  token: z.string().max(255),
  user: z.string().max(255),
  proxyName: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  tunnelType: z.enum(['tcp', 'http', 'https']),
  customDomain: z.string().max(253),
  proxyProtocol: z.boolean(),
  healthCheckMux: z.boolean(),
});

const fileListSchema = z.object({
  userId: z.number().int().positive(),
  path: z.string().max(900).default(''),
});

const fileDownloadSchema = z.object({
  userId: z.number().int().positive(),
  path: z.string().min(1).max(900),
});

function toAdminUser(user: PublicUser) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    securityMode: user.securityMode ?? false,
    mustChangePassword: user.mustChangePassword,
    lastLoginAt: user.lastLoginAt,
    avatarDataUrl: user.avatarDataUrl ?? null,
    createdAt: user.createdAt,
  };
}

function serverStatus(context: IpcContext): ServerStatus {
  return {
    ...context.server.getStatus(),
    certificate: context.tls.getInfo(),
  };
}

function failure(error: unknown): Result<never> {
  if (error instanceof AuthError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof AdminError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof ServerError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof TlsError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof FrpError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof DdnsError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof CaError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof FileServiceError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof PathSecurityError) {
    return { ok: false, code: error.code, message: error.message };
  }

  console.error('[ipc] 未处理错误', error);
  return {
    ok: false,
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : '操作失败，请查看日志',
  };
}

function isTrustedSender(event: IpcMainInvokeEvent, context: IpcContext): boolean {
  const window = context.getWindow();
  if (window === null || window.isDestroyed()) return false;
  if (event.sender.id !== window.webContents.id) return false;

  const frame = event.senderFrame;
  if (frame === null) return false;

  const url = frame.url.replaceAll('\\', '/');
  return url.startsWith('file://') && url.includes('/dist/admin/');
}

function register<TInput, TOutput>(
  channel: string,
  schema: z.ZodType<TInput>,
  handler: Handler<TInput, TOutput>,
  options: { requireAdmin?: boolean } = {},
): void {
  const requireAdmin = options.requireAdmin ?? true;

  ipcMain.handle(channel, async (event, rawInput: unknown) => {
    const context = IPC_CONTEXT;
    if (context === null) {
      return { ok: false, code: 'NOT_READY', message: '应用尚未完成初始化' } satisfies Result<never>;
    }

    if (!isTrustedSender(event, context)) {
      console.warn('[ipc] 拒绝不可信来源', channel, event.senderFrame?.url);
      return { ok: false, code: 'IPC_UNTRUSTED', message: '非法请求来源' } satisfies Result<never>;
    }

    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        message: parsed.error.issues[0]?.message ?? '参数不合法',
      } satisfies Result<never>;
    }

    try {
      if (requireAdmin) context.session.require();
      const data = await handler(parsed.data, context);
      return { ok: true, data } satisfies Result<TOutput>;
    } catch (error) {
      return failure(error);
    }
  });
}

let IPC_CONTEXT: IpcContext | null = null;

export function registerIpc(context: IpcContext): void {
  IPC_CONTEXT = context;

  register(
    IPC.authStatus,
    z.undefined(),
    (): AdminStatus => {
      const user = context.session.current();
      return {
        needsSetup: context.services.users.findAdmin() === null,
        authenticated: user !== null,
        user: user === null ? null : toAdminUser(user),
        version: context.version,
        dataDir: context.dataDir,
        storageDir: context.storageRoot,
        pluginsDir: context.pluginsDir,
      };
    },
    { requireAdmin: false },
  );

  register(
    IPC.authSetup,
    setupSchema,
    async (input) => {
      if (context.services.users.findAdmin() !== null) {
        throw new AdminError(ADMIN_ERROR.ADMIN_EXISTS, '管理员已存在，无法重复初始化');
      }
      const created = await context.adminUsers.createAdmin({
        username: input.username,
        password: input.password,
      });
      await context.session.login(created.username, input.password);
      return toAdminUser(created);
    },
    { requireAdmin: false },
  );

  register(
    IPC.authLogin,
    loginSchema,
    async (input) => {
      const user = await context.session.login(input.username, input.password);
      return toAdminUser(user);
    },
    { requireAdmin: false },
  );

  register(
    IPC.authLogout,
    z.undefined(),
    () => {
      context.session.logout();
      return null;
    },
    { requireAdmin: false },
  );

  register(IPC.authChangePassword, changePasswordSchema, async (input) => {
    const admin = context.session.require();
    await context.services.auth.changePassword({
      userId: admin.id,
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
    });
    context.session.logout();
    return null;
  });

  const actor = (): { id: number; username: string } => {
    const user = context.session.require();
    return { id: user.id, username: user.username };
  };

  register(IPC.usersList, z.undefined(), (): ManagedUser[] => context.adminUsers.list());

  register(IPC.usersCreate, createUserSchema, async (input) => {
    return context.adminUsers.createUser(input, actor());
  });

  register(IPC.usersSetQuota, setQuotaSchema, (input) => {
    context.adminUsers.setQuota(input.userId, input.quotaBytes, actor());
    return null;
  });

  register(IPC.usersResetPassword, resetPasswordSchema, async (input) => {
    await context.adminUsers.resetPassword(input.userId, input.newPassword, actor());
    return null;
  });

  register(IPC.usersUnlock, z.object({ userId: z.number().int().positive() }), (input) => {
    context.adminUsers.unlockUser(input.userId, actor());
    return null;
  });

  register(IPC.usersSetStatus, setStatusSchema, (input) => {
    context.adminUsers.setStatus(input.userId, input.status, actor());
    return null;
  });

  register(IPC.usersSetSecurityMode, z.object({ userId: z.number().int().positive(), enabled: z.boolean() }), (input) => {
    context.adminUsers.setSecurityMode(input.userId, input.enabled, actor());
    return null;
  });

  register(IPC.usersClearRenameLimit, z.object({ userId: z.number().int().positive() }), (input) => {
    context.adminUsers.clearRenameLimit(input.userId, actor());
    return null;
  });

  register(IPC.usersIpHistory, z.object({ userId: z.number().int().positive() }), (input) => {
    return context.adminUsers.ipHistory(input.userId);
  });

  register(IPC.usersOnlineSessions, z.object({ userId: z.number().int().positive() }), (input) => {
    return context.adminUsers.onlineSessions(input.userId);
  });

  register(IPC.usersRevokeSession, z.object({
    userId: z.number().int().positive(),
    sessionId: z.string().regex(/^[a-f0-9]{16,128}$/i),
  }), (input) => {
    if (!context.adminUsers.revokeSession(input.userId, input.sessionId, actor())) {
      throw new Error('会话不存在或已失效');
    }
    return null;
  });

  register(IPC.usersRemove, removeUserSchema, async (input) => {
    await context.adminUsers.remove(input.userId, input.deleteFiles, actor());
    return null;
  });

  register(IPC.adminRenameSelf, z.object({ username: z.string().min(1).max(64) }), (input) => {
    return context.adminUsers.renameSelf(actor(), input.username);
  });

  register(IPC.serverStatus, z.undefined(), (): ServerStatus => serverStatus(context));

  register(IPC.serverSetOnline, onlineSchema, async (input): Promise<ServerStatus> => {
    const admin = actor();
    const settings = context.services.settings;

    if (input.enabled) {
      const port = context.server.getStatus().port;
      try {
        await context.server.start(port);
      } catch (error) {
        settings.set('server.online', false, admin.id);
        context.services.audit.record({
          actorType: 'admin',
          actorId: admin.id,
          action: 'server.online.start',
          result: 'error',
          targetType: 'server',
          targetId: String(port),
          detail: { message: error instanceof Error ? error.message : String(error) },
        });
        throw error;
      }

      settings.set('server.online', true, admin.id);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'server.online.start',
        result: 'success',
        targetType: 'server',
        targetId: String(port),
        detail: { port },
      });
    } else {
      await context.server.stop();
      await context.frp.stop().catch(() => {});
      settings.set('server.online', false, admin.id);
      settings.set('frp.enabled', false, admin.id);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'server.online.stop',
        result: 'success',
        targetType: 'server',
        detail: {},
      });
    }

    return serverStatus(context);
  });

  register(IPC.serverSetAutoStart, z.object({ enabled: z.boolean() }), (input): ServerStatus => {
    const admin = actor();
    context.services.settings.set('server.autoStart', input.enabled, admin.id);
    return serverStatus(context);
  });

  register(IPC.serverGetSchedule, z.undefined(), () => context.automation.getSchedule());

  register(
    IPC.serverSetSchedule,
    z.object({
      enabled: z.boolean(),
      start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }),
    (input) => {
      const admin = actor();
      context.services.settings.set('server.scheduleEnabled', input.enabled, admin.id);
      context.services.settings.set('server.scheduleStart', input.start, admin.id);
      context.services.settings.set('server.scheduleEnd', input.end, admin.id);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'server.schedule.update',
        result: 'success',
        targetType: 'server',
        detail: input,
      });
      return context.automation.getSchedule();
    },
  );

  register(IPC.serverSetPort, portSchema, async (input): Promise<ServerStatus> => {
    const admin = actor();
    const settings = context.services.settings;
    const status = context.server.getStatus();
    const oldPort = status.port;

    if (input.port === oldPort) {
      return serverStatus(context);
    }

    if (!(await isPortAvailable(input.port, context.services.settings.get('server.bind')))) {
      throw new ServerError(
        SERVER_ERROR.PORT_IN_USE,
        `端口 ${input.port} 已被占用，请换一个端口`,
      );
    }

    if (status.running) {
      await context.server.stop();
      try {
        await context.server.start(input.port);
      } catch (error) {
        // 启动新端口失败时回滚到旧端口，尽量保持在线模式可用
        try {
          await context.server.start(oldPort);
        } catch {
          settings.set('server.online', false, admin.id);
        }
        throw error;
      }
    } else {
      context.server.setConfiguredPort(input.port);
    }

    settings.set('server.port', input.port, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'server.port.update',
      result: 'success',
      targetType: 'server',
      detail: { from: oldPort, to: input.port, wasRunning: status.running },
    });

    try {
      await context.frp.restartIfRunning();
    } catch (error) {
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'frp.restart',
        result: 'error',
        targetType: 'frp',
        detail: { message: error instanceof Error ? error.message : String(error) },
      });
    }

    return serverStatus(context);
  });

  register(IPC.serverApplyNetwork, applyNetworkSchema, async (input): Promise<ServerStatus> => {
    const admin = actor();
    const settings = context.services.settings;
    const current = context.server.getStatus();
    const nextHttps = input.protocol === 'https';
    const nextMtls = nextHttps ? (input.mtlsEnabled ?? current.mtlsEnabled) : false;

    if (nextHttps) {
      context.tls.validate();
    }

    if (nextHttps && nextMtls) {
      if (!context.ca.getCAInfo().exists || context.ca.getCACertBuffer() === null) {
        throw new ServerError(
          SERVER_ERROR.TLS_NOT_CONFIGURED,
          '启用双向认证前需要先生成私有 CA',
        );
      }
    }

    const sameTarget =
      current.port === input.port &&
      current.httpsEnabled === nextHttps &&
      current.mtlsEnabled === nextMtls;
    if (sameTarget) {
      return serverStatus(context);
    }

    if (current.running) {
      if (current.port !== input.port && !(await isPortAvailable(input.port, context.services.settings.get('server.bind')))) {
        throw new ServerError(
          SERVER_ERROR.PORT_IN_USE,
          `端口 ${input.port} 已被占用，请换一个端口`,
        );
      }
    } else if (!(await isPortAvailable(input.port, context.services.settings.get('server.bind')))) {
      throw new ServerError(
        SERVER_ERROR.PORT_IN_USE,
        `端口 ${input.port} 已被占用，请换一个端口`,
      );
    }

    const wasRunning = current.running;
    const oldHttps = current.httpsEnabled;
    const oldMtls = current.mtlsEnabled;

    if (wasRunning) {
      await context.server.stop();
    }

    context.server.configureHttps(nextHttps);
    context.server.configureMtls(nextMtls);

    try {
      if (wasRunning) {
        await context.server.start(input.port);
      } else {
        context.server.setConfiguredPort(input.port);
      }
    } catch (error) {
      // 回滚协议、端口与 mTLS，尽量恢复原服务
      context.server.configureHttps(oldHttps);
      context.server.configureMtls(oldMtls);
      if (wasRunning) {
        try {
          await context.server.start(current.port);
        } catch {
          settings.set('server.online', false, admin.id);
        }
      }
      throw error;
    }

    settings.set('server.httpsEnabled', nextHttps, admin.id);
    settings.set('server.mtlsEnabled', nextMtls, admin.id);
    settings.set('server.port', input.port, admin.id);

    try {
      await context.frp.restartIfRunning();
    } catch (error) {
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'frp.restart',
        result: 'error',
        targetType: 'frp',
        detail: { message: error instanceof Error ? error.message : String(error) },
      });
    }

    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'server.network.update',
      result: 'success',
      targetType: 'server',
      detail: {
        from: {
          protocol: oldHttps ? 'https' : 'http',
          port: current.port,
          mtls: oldMtls,
        },
        to: { protocol: input.protocol, port: input.port, mtls: nextMtls },
      },
    });

    return serverStatus(context);
  });

  register(IPC.serverCertificate, z.undefined(), () => context.tls.getInfo());

  register(IPC.serverImportCertificate, certificateKindSchema, async (input) => {
    const window = context.getWindow();
    if (window === null) throw new Error('主窗口不可用');

    const admin = actor();
    const isCert = input.kind === 'cert';
    const selection = await dialog.showOpenDialog(window, {
      title: isCert ? '选择证书文件' : '选择私钥文件',
      properties: ['openFile'],
      filters: isCert
        ? [{ name: '证书文件', extensions: ['crt', 'pem', 'cer'] }]
        : [{ name: '私钥文件', extensions: ['key', 'pem'] }],
    });

    if (selection.canceled || selection.filePaths.length === 0) {
      return { imported: false, certificate: context.tls.getInfo() };
    }

    const certificate = await context.tls.importFile(selection.filePaths[0]!, input.kind);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'server.tls.import',
      result: 'success',
      targetType: 'server',
      targetId: input.kind,
      detail: { fileName: path.basename(selection.filePaths[0]!) },
    });

    return { imported: true, certificate };
  });

  const adminSettings = () => buildAdminSettings(context.services);

  register(IPC.settingsGet, z.undefined(), () => adminSettings());

  register(
    IPC.settingsPersonalizationGet,
    z.undefined(),
    () => new AdminPersonalizationService(context.services).get(),
    { requireAdmin: false },
  );

  register(IPC.settingsPersonalizationSet, z.object({
    enabled: z.boolean().optional(),
    accentColor: z.string().max(16).optional(),
    accentColorDark: z.string().max(16).optional(),
    accentColorLight: z.string().max(16).optional(),
    accentColorAuto: z.boolean().optional(),
    opacity: z.number().min(0.4).max(1),
    opacitySecondary: z.number().min(0.4).max(1).optional(),
    uiColorDark: z.string().max(16).optional(),
    uiColorLight: z.string().max(16).optional(),
    uiColorAuto: z.boolean().optional(),
    gradients: z.object({
      auto: z.boolean().optional(),
      colorDark: z.string().max(16).optional(),
      colorLight: z.string().max(16).optional(),
    }).optional(),
    maskEnabled: z.boolean().optional(),
    maskOpacity: z.number().min(0).max(1).optional(),
    maskBlur: z.number().min(0).max(40).optional(),
  }), (input) => {
    return new AdminPersonalizationService(context.services).update(input, actor().id);
  });

  register(IPC.settingsPersonalizationApplyPreset, z.undefined(), () => {
    return new AdminPersonalizationService(context.services).applyPreset(actor().id);
  });

  register(IPC.settingsPersonalizationReset, z.undefined(), () => {
    return new AdminPersonalizationService(context.services).reset(actor().id);
  });

  register(IPC.settingsPersonalizationImportAsset, z.object({
    kind: z.enum(['background-dark', 'background-light', 'font']),
    fileName: z.string().max(300).optional(),
    contentBase64: z.string().optional(),
  }), async (input) => {
    const service = new AdminPersonalizationService(context.services);
    const isBackground = input.kind !== 'font';
    let fileName = input.fileName;
    let bytes: Buffer;
    if (fileName && input.contentBase64 !== undefined) {
      bytes = Buffer.from(input.contentBase64, 'base64');
    } else {
      const window = context.getWindow();
      if (window === null) throw new Error('主窗口不可用');
      const selection = await dialog.showOpenDialog(window, {
        title: isBackground ? '选择管理端背景图片' : '选择管理端字体文件',
        properties: ['openFile'],
        filters: isBackground
          ? [{ name: '背景图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
          : [{ name: '字体文件', extensions: ['woff2', 'woff', 'ttf', 'otf'] }],
      });
      if (selection.canceled || selection.filePaths.length === 0) return null;
      const selected = selection.filePaths[0]!;
      fileName = path.basename(selected);
      const lowLevel = context.services.settings.getLowLevel();
      const limit = isBackground ? lowLevel.maxAdminBackgroundBytes : lowLevel.maxAdminFontBytes;
      if (statSync(selected).size > limit) {
        throw new Error(`${isBackground ? '背景图片' : '字体文件'}超过底层安全控制设置的大小上限`);
      }
      bytes = readFileSync(selected);
    }
    return service.importAsset(input.kind, fileName, bytes, actor().id);
  });

  register(IPC.settingsPersonalizationRemoveAsset, z.object({
    kind: z.enum(['background-dark', 'background-light', 'font']),
  }), (input) => new AdminPersonalizationService(context.services).removeAsset(input.kind, actor().id));

  register(IPC.settingsSetPublicRegistration, publicRegistrationSchema, (input) => {
    const admin = actor();
    context.services.settings.set('allow_public_registration', input.enabled, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'settings.public-registration',
      result: 'success',
      targetType: 'settings',
      detail: { enabled: input.enabled },
    });
    return adminSettings();
  });

  register(
    IPC.settingsSetTrustProxy,
    z.object({ enabled: z.boolean() }),
    async (input) => {
      const admin = actor();
      const settings = context.services.settings;
      const status = context.server.getStatus();
      const previous = settings.get('network.trustProxy');

      settings.set('network.trustProxy', input.enabled, admin.id);

      if (status.running) {
        try {
          await context.server.stop();
          await context.server.start(status.port);
        } catch (error) {
          settings.set('network.trustProxy', previous, admin.id);
          try {
            await context.server.start(status.port);
          } catch {
            settings.set('server.online', false, admin.id);
          }
          throw error;
        }
      }

      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'settings.trust-proxy',
        result: 'success',
        targetType: 'settings',
        detail: { enabled: input.enabled, restarted: status.running },
      });

      return adminSettings();
    },
  );

  register(IPC.settingsSetAdminWeb, z.object({ intranetOnly: z.boolean() }), (input) => {
    const admin = actor();
    context.services.settings.set('adminWeb.intranetOnly', input.intranetOnly, admin.id);
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'settings.admin-web', result: 'success', targetType: 'settings', detail: input });
    return adminSettings();
  });

  register(IPC.settingsSetSecurity, z.object({
    mode: z.enum(['simple', 'advanced']),
    enabled: z.boolean(),
    maxLoginFailures: z.number().int().min(3).max(50),
    lockBaseMinutes: z.number().int().min(1).max(1440),
    lockMaxMinutes: z.number().int().min(1).max(10080),
    ipLoginLimit: z.number().int().min(1).max(10000),
    ipWindowMinutes: z.number().int().min(1).max(1440),
    ipLockMinutes: z.number().int().min(1).max(1440),
    simpleRegisterLimit: z.number().int().min(1).max(1000),
    renameEnabled: z.boolean(),
    renameLimit: z.number().int().min(1).max(100),
    renameWindowHours: z.number().int().min(1).max(8760),
    renameLockHours: z.number().int().min(1).max(8760),
    capEnabled: z.boolean(),
    capLoginFailures: z.number().int().min(1).max(100),
    capRegistrationLimit: z.number().int().min(1).max(100),
    capShareLimit: z.number().int().min(1).max(100),
    policy: z.string().max(50_000),
    adminIdleEnabled: z.boolean().default(true),
    adminIdleMinutes: z.number().int().min(1).max(1440).default(30),
    lowLevel: z.record(z.string(), z.unknown()).default({}),
  }), (input) => {
    const admin = actor();
    const settings = context.services.settings;
    const previousMode = settings.get('security.mode');
    if (previousMode !== input.mode) {
      // Modes must not inherit each other's runtime bans/locks/counters.
      context.services.securityPolicy.clearAll();
    }
    settings.set('security.mode', input.mode, admin.id);
    settings.set('security.lockEnabled', input.enabled, admin.id);
    settings.set('security.maxLoginFailures', input.maxLoginFailures, admin.id);
    settings.set('security.lockBaseMinutes', input.lockBaseMinutes, admin.id);
    settings.set('security.lockMaxMinutes', input.lockMaxMinutes, admin.id);
    settings.set('security.ipLoginLimit', input.ipLoginLimit, admin.id);
    settings.set('security.ipWindowMinutes', input.ipWindowMinutes, admin.id);
    settings.set('security.ipLockMinutes', input.ipLockMinutes, admin.id);
    settings.set('security.simpleRegisterLimit', input.simpleRegisterLimit, admin.id);
    resetLimitedIps();
    settings.set('security.renameEnabled', input.renameEnabled, admin.id);
    settings.set('security.renameLimit', input.renameLimit, admin.id);
    settings.set('security.renameWindowHours', input.renameWindowHours, admin.id);
    settings.set('security.renameLockHours', input.renameLockHours, admin.id);
    settings.set('security.capEnabled', input.capEnabled, admin.id);
    settings.set('security.capLoginFailures', input.capLoginFailures, admin.id);
    settings.set('security.capRegistrationLimit', input.capRegistrationLimit, admin.id);
    settings.set('security.capShareLimit', input.capShareLimit, admin.id);
    settings.set('security.policy', input.policy, admin.id);
    settings.set('security.adminIdleEnabled', input.adminIdleEnabled, admin.id);
    settings.set('security.adminIdleMinutes', input.adminIdleMinutes, admin.id);
    const lowLevel = clampLowLevelSecurity(input.lowLevel as Partial<LowLevelSecurity>);
    settings.set('security.lowLevel', JSON.stringify(lowLevel), admin.id);
    settings.set('upload.maxFileBytes', lowLevel.maxFileBytes, admin.id);
    settings.set('security.simpleRegisterLimit', lowLevel.registrationLimit, admin.id);
    settings.set('security.sessionTtlHours', lowLevel.sessionTtlHours, admin.id);
    settings.set('scan.localMaxBytes', lowLevel.clamavMaxBytes, admin.id);
    settings.set('scan.localTimeoutSeconds', lowLevel.clamavTimeoutSeconds, admin.id);
    settings.set('maxConcurrentExtractions', lowLevel.maxConcurrentExtractions, admin.id);
    settings.set('maxConcurrentScans', lowLevel.maxConcurrentScans, admin.id);
    settings.set('maxConcurrentHeavyPreviews', lowLevel.maxConcurrentHeavyPreviews, admin.id);
    settings.set('maxConcurrentPreviewsPerUser', lowLevel.maxConcurrentPreviewsPerUser, admin.id);
    settings.set('maxLogSizeMB', lowLevel.maxLogSizeMB, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'settings.security.update',
      result: 'success',
      targetType: 'settings',
      detail: input,
    });
    return adminSettings();
  });

  register(IPC.settingsSetResources, z.object({
    maxConcurrentExtractions: z.number().int().min(1).max(1000),
    maxConcurrentScans: z.number().int().min(1).max(1000),
    maxConcurrentHeavyPreviews: z.number().int().min(1).max(1000),
    maxConcurrentPreviewsPerUser: z.number().int().min(1).max(1000),
    maxLogSizeMB: z.number().int().min(1).max(100000),
  }), (input) => {
    const admin = actor();
    const settings = context.services.settings;
    settings.set('maxConcurrentExtractions', input.maxConcurrentExtractions, admin.id);
    settings.set('maxConcurrentScans', input.maxConcurrentScans, admin.id);
    settings.set('maxConcurrentHeavyPreviews', input.maxConcurrentHeavyPreviews, admin.id);
    settings.set('maxConcurrentPreviewsPerUser', input.maxConcurrentPreviewsPerUser, admin.id);
    settings.set('maxLogSizeMB', input.maxLogSizeMB, admin.id);
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'settings.resources', result: 'success', targetType: 'settings', detail: input });
    context.services.events.emit('resource.alert', { category: '本地资源配布', message: '资源并发上限已更新', ...input });
    return adminSettings();
  });

  register(IPC.settingsResetDefaults, z.undefined(), () => {
    const admin = actor();
    context.services.settings.resetUserConfig(admin.id);
    context.services.securityPolicy.clearAll();
    resetLimitedIps();
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'settings.reset-defaults', result: 'success', targetType: 'settings' });
    return adminSettings();
  });

  register(IPC.resourcesClearCache, z.undefined(), async () => {
    const admin = actor();
    const result = await clearResourceCache(context.services);
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'resources.clear-cache', result: 'success', targetType: 'settings', detail: result });
    return result;
  });

  register(IPC.settingsSetAddressMode, z.object({ target: z.enum(['guest', 'share', 'webdav']), mode: z.enum(['auto', 'public']), baseUrl: z.string().max(500).optional() }), (input) => {
    const admin = actor();
    const modeKey = input.target === 'guest' ? 'guest.addressMode' : input.target === 'share' ? 'share.addressMode' : 'webdav.addressMode';
    const baseKey = input.target === 'guest' ? 'guest.base_url' : input.target === 'share' ? 'share.base_url' : 'webdav.base_url';
    context.services.settings.set(modeKey, input.mode, admin.id);
    if (input.baseUrl !== undefined) context.services.settings.set(baseKey, input.baseUrl.trim(), admin.id);
    return adminSettings();
  });

  register(IPC.settingsSetDefaultQuota, z.object({ bytes: z.number().int().min(0).max(1024 ** 5) }), (input) => {
    const admin = actor();
    context.services.settings.set('user.defaultQuotaBytes', input.bytes, admin.id);
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'settings.default-quota', result: 'success', targetType: 'settings', detail: input });
    return adminSettings();
  });

  register(IPC.settingsSetCacheCleanup, z.object({
    autoEnabled: z.boolean(),
    intervalHours: z.number().int().min(1).max(720),
  }), (input) => {
    const admin = actor();
    context.services.settings.set('cacheCleanup.autoEnabled', input.autoEnabled, admin.id);
    context.services.settings.set('cacheCleanup.intervalHours', input.intervalHours, admin.id);
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'settings.cache-cleanup', result: 'success', targetType: 'settings', detail: input });
    return adminSettings();
  });

  register(IPC.settingsSetDownload, z.object({
    fileAllocation: z.enum(['none', 'trunc']),
    btLpd: z.boolean(),
    antiLeech: z.boolean().optional().default(true),
    extraTrackers: z.string().max(4000).optional(),
    proxyUrl: z.string().max(500).refine((value) => {
      if (value.trim() === '') return true;
      try {
        return new URL(value).protocol === 'http:';
      } catch {
        return false;
      }
    }, '代理地址必须是 http:// 地址或留空'),
  }), (input) => {
    const admin = actor();
    context.services.settings.set('download.fileAllocation', input.fileAllocation, admin.id);
    context.services.settings.set('download.btLpd', input.btLpd, admin.id);
    context.services.settings.set('download.antiLeech', input.antiLeech, admin.id);
    context.services.settings.set('download.extraTrackers', (input.extraTrackers ?? '').trim(), admin.id);
    context.services.settings.set('download.proxyUrl', input.proxyUrl.trim(), admin.id);
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'settings.download', result: 'success', targetType: 'settings', detail: input });
    return adminSettings();
  });

  register(IPC.settingsGetPeerBlocklist, z.undefined(), () => context.services.downloader.peerBlocklistInfo());
  register(IPC.settingsGetPeerBlocklistRules, z.undefined(), () => context.services.downloader.peerBlocklistRules());
  register(IPC.settingsGetPeerBans, z.undefined(), () => context.services.downloader.peerBanInfo());

  register(IPC.settingsSetPeerBlocklist, z.string().max(5 * 1024 * 1024), async (text) => {
    const admin = actor();
    const result = await context.services.downloader.importPeerBlocklist(text);
    context.services.audit.record({
      actorType: 'admin', actorId: admin.id, action: 'settings.peer-blocklist',
      result: 'success', targetType: 'settings', detail: result,
    });
    return { ...result, ...context.services.downloader.peerBlocklistInfo() };
  });

  register(IPC.settingsSetPermissions, featurePermissionsSchema, (input) => {
    const admin = actor();
    const settings = context.services.settings;
    settings.set('allow_user_preview_image', input.allowUserPreviewImage, admin.id);
    settings.set('allow_user_preview_video', input.allowUserPreviewVideo, admin.id);
    settings.set('allow_user_preview_pdf', input.allowUserPreviewPdf, admin.id);
    settings.set('allow_user_preview_office', input.allowUserPreviewOffice, admin.id);
    settings.set('allow_user_extract', input.allowUserExtract, admin.id);
    settings.set('allow_user_scan', input.allowUserScan, admin.id);
    settings.set('allow_user_compress', input.allowUserCompress, admin.id);
    settings.set('allow_user_download', input.allowUserDownload, admin.id);
    settings.set('allow_user_bt', input.allowUserBt, admin.id);
    settings.set('allow_user_direct_share', input.allowUserDirectShare, admin.id);
    settings.set('allow_user_archive_preview', input.allowUserArchivePreview, admin.id);
    settings.set('allow_guest_mode', input.allowGuestMode, admin.id);
    settings.set('allow_user_webdav', input.allowUserWebdav, admin.id);
    settings.set('allow_user_certificate', input.allowUserCertificate, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'settings.permissions',
      result: 'success',
      targetType: 'settings',
      detail: input,
    });
    return adminSettings();
  });

  register(IPC.settingsSetScan, scanConfigSchema, (input) => {
    const admin = actor();
    const settings = context.services.settings;
    settings.set('scan.enabled', input.enabled, admin.id);
    settings.set('scan.mode', input.mode, admin.id);
    settings.set('scan.api_key', input.apiKey, admin.id);
    settings.set('scan.local_path', input.localPath, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'settings.scan',
      result: 'success',
      targetType: 'settings',
      detail: {
        enabled: input.enabled,
        mode: input.mode,
        hasApiKey: input.apiKey.length > 0,
        localPath: input.localPath,
      },
    });
    return adminSettings();
  });

  register(IPC.settingsSetAi, aiConfigSchema, (input) => {
    const admin = actor();
    context.services.ai.saveAdmin(input);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'settings.ai',
      result: 'success',
      targetType: 'settings',
      detail: {
        enabled: input.enabled,
        mode: input.mode,
        hasApiKey: Boolean(input.apiKey && !input.apiKey.includes('***')),
      },
    });
    return adminSettings();
  });

  register(
    IPC.settingsSetHosting,
    z.object({
      enabled: z.boolean(),
      baseUrl: z.string().max(500),
      baseDomain: z.string().max(255).default('').transform(normalizeBaseDomain).refine((value) => value === '' || isValidBaseDomain(value), '泛域名格式不正确，例如 pan.example.com'),
      mode: z.enum(['auto', 'public']).default('auto'),
    }),
    (input) => {
      const admin = actor();
      context.services.settings.set('hosting.enabled', input.enabled, admin.id);
      context.services.settings.set('hosting.mode', input.mode, admin.id);
      context.services.settings.set('hosting.base_url', input.baseUrl.trim(), admin.id);
      context.services.settings.set('network.baseDomain', input.baseDomain, admin.id);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'settings.hosting',
        result: 'success',
        targetType: 'settings',
        detail: { enabled: input.enabled, mode: input.mode, baseUrl: input.baseUrl },
      });
      return adminSettings();
    },
  );

  register(IPC.settingsSetMail, mailConfigSchema, (input) => {
    const admin = actor();
    context.services.mail.save(input);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'settings.mail',
      result: 'success',
      targetType: 'settings',
      detail: {
        enabled: input.enabled,
        host: input.host,
        hasPass: Boolean(input.pass && !input.pass.includes('***')),
      },
    });
    return adminSettings();
  });

  register(IPC.settingsTestMail, z.undefined(), () => context.services.mail.sendTest());

  register(
    IPC.logsGet,
    z.object({ limit: z.number().int().min(1).max(500).optional() }).optional(),
    (input) => {
      const limit = input?.limit ?? 200;
      return {
        runtime: getRecentLogs(limit),
        audit: context.services.audit.list({ limit }),
      };
    },
  );

  register(IPC.logsExport, z.object({
    runtime: z.array(z.string()),
    audit: z.array(z.unknown()),
  }), async (input) => {
    const window = context.getWindow();
    if (window === null) throw new Error('主窗口不可用');
    const admin = actor();
    const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '');
    const selection = await dialog.showSaveDialog(window, {
      title: '导出运行与审计日志',
      defaultPath: path.join(app.getPath('documents'), `cloudbox-logs-${stamp}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (selection.canceled || !selection.filePath) return { saved: false };
    await writeFile(selection.filePath, JSON.stringify({ exportedAt: new Date().toISOString(), ...input }, null, 2), 'utf8');
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'logs.export', result: 'success', targetType: 'logs', detail: { fileName: path.basename(selection.filePath) } });
    return { saved: true, fileName: path.basename(selection.filePath) };
  });

  register(IPC.logsClear, z.undefined(), () => {
    const admin = actor();
    clearAdminLogs(context.services.audit);
    context.services.audit.record({ actorType: 'admin', actorId: admin.id, action: 'logs.clear', result: 'success', targetType: 'logs' });
    return null;
  });

  register(IPC.caInfo, z.undefined(), () => context.ca.getCAInfo());
  register(IPC.caCreate, z.undefined(), async () => {
    const admin = actor();
    const info = await context.ca.createPrivateCA();
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'ca.create',
      result: 'success',
      targetType: 'ca',
      detail: { fingerprint: info.fingerprint },
    });
    return info;
  });

  register(IPC.caInstall, z.undefined(), async () => {
    const admin = actor();
    const info = await context.ca.installCA();
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'ca.install',
      result: 'success',
      targetType: 'ca',
      detail: { fingerprint: info.fingerprint },
    });
    return info;
  });

  register(IPC.caUninstall, z.undefined(), async () => {
    const admin = actor();
    const info = await context.ca.uninstallCA();
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'ca.uninstall',
      result: 'success',
      targetType: 'ca',
      detail: { fingerprint: info.fingerprint },
    });
    return info;
  });

  register(IPC.caIssueServerCert, z.object({ extraHosts: z.string().max(1000).default('') }), async (input) => {
    const admin = actor();
    const certificate = await context.ca.issueServerCert(input.extraHosts);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'ca.issue-server-cert',
      result: 'success',
      targetType: 'server',
      detail: { subject: certificate.subject, fingerprint: certificate.fingerprint },
    });
    return certificate;
  });

  register(IPC.caExportClientCert, z.undefined(), async () => {
    const window = context.getWindow();
    if (window === null) throw new Error('主窗口不可用');

    const admin = actor();
    const selection = await dialog.showSaveDialog(window, {
      title: '导出客户端证书',
      defaultPath: path.join(app.getPath('documents'), 'cloudbox-client.p12'),
      buttonLabel: '导出',
      filters: [
        { name: 'PKCS#12 证书', extensions: ['p12', 'pfx'] },
        { name: 'PEM 证书', extensions: ['pem'] },
      ],
    });

    if (selection.canceled || !selection.filePath) {
      return { saved: false };
    }

    let target = selection.filePath;
    if (!/\.(p12|pfx|pem)$/i.test(target)) {
      target = `${target}.p12`;
    }

    const result = await context.ca.issueClientCert(target);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'ca.export-client-cert',
      result: 'success',
      targetType: 'ca',
      detail: { fileName: result.fileName },
    });
    return result;
  });

  register(IPC.frpGetSync, z.undefined(), () => ({ enabled: context.services.settings.get('frp.syncWithServer') }));

  const ddnsService = (): AdminDdnsService => new AdminDdnsService({
    ddns: context.services.ddns,
    config: context.services.ddnsConfig,
    settings: context.services.settings,
  });
  const ddnsConfigSchema = z.object({
    provider: z.enum(['alidns', 'tencentcloud', 'cloudflare', 'huaweicloud']),
    secretId: z.string().max(2000).optional(),
    secretKey: z.string().max(2000).optional(),
    domain: z.string().max(253),
    ipv4: z.boolean(),
    ipv6: z.boolean(),
    ttl: z.string().max(10),
  });

  register(IPC.ddnsStatus, z.undefined(), () => ddnsService().status());
  register(IPC.ddnsSaveConfig, ddnsConfigSchema, async (input): Promise<DdnsStatus> => {
    return ddnsService().saveConfig(input as DdnsConfigInput);
  });
  register(IPC.ddnsStart, z.undefined(), async () => ddnsService().start());
  register(IPC.ddnsStop, z.undefined(), async () => ddnsService().stop());
  register(IPC.ddnsRestart, z.undefined(), async () => ddnsService().restart());
  register(IPC.ddnsGetSync, z.undefined(), () => ddnsService().getSync());
  register(IPC.ddnsSetSync, z.object({ enabled: z.boolean() }), (input) => ddnsService().setSync(input.enabled));

  register(IPC.frpSetSync, z.object({ enabled: z.boolean() }), (input) => {
    const admin = actor();
    context.services.settings.set('frp.syncWithServer', input.enabled, admin.id);
    return { enabled: input.enabled };
  });

  register(IPC.frpStatus, z.undefined(), () => context.frp.getStatus());

  register(IPC.frpSaveConfig, frpConfigSchema, async (input): Promise<FrpStatus> => {
    const admin = actor();
    const status = await context.frp.setConfig(input);
    context.services.settings.set('frp.serverAddr', input.serverAddr, admin.id);
    context.services.settings.set('frp.serverPort', input.serverPort, admin.id);
    context.services.settings.set('frp.remotePort', input.remotePort, admin.id);
    context.services.settings.set('frp.token', input.token, admin.id);
    context.services.settings.set('frp.user', input.user, admin.id);
    context.services.settings.set('frp.proxyName', input.proxyName, admin.id);
    context.services.settings.set('frp.tunnelType', input.tunnelType, admin.id);
    context.services.settings.set('frp.customDomain', input.customDomain, admin.id);
    context.services.settings.set('frp.proxyProtocol', input.proxyProtocol, admin.id);
    context.services.settings.set('frp.healthCheckMux', input.healthCheckMux, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'frp.config.update',
      result: 'success',
      targetType: 'frp',
      detail: {
        serverAddr: input.serverAddr,
        serverPort: input.serverPort,
        remotePort: input.remotePort,
        proxyName: input.proxyName,
      },
    });
    return status;
  });

  register(IPC.frpStart, z.undefined(), async () => {
    const admin = actor();
    const status = await context.frp.start();
    context.services.settings.set('frp.enabled', true, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'frp.start',
      result: 'success',
      targetType: 'frp',
    });
    return status;
  });

  register(IPC.frpStop, z.undefined(), async () => {
    const admin = actor();
    const status = await context.frp.stop();
    context.services.settings.set('frp.enabled', false, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'frp.stop',
      result: 'success',
      targetType: 'frp',
    });
    return status;
  });

  register(IPC.frpRestart, z.undefined(), async () => {
    const admin = actor();
    const status = await context.frp.restart();
    context.services.settings.set('frp.enabled', true, admin.id);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'frp.restart',
      result: 'success',
      targetType: 'frp',
    });
    return status;
  });

  const resolveUser = (userId: number) => {
    const record = context.services.users.findById(userId);
    if (record === null) {
      throw new AdminError(ADMIN_ERROR.USER_NOT_FOUND, '用户不存在');
    }
    return toSessionUser(record);
  };

  const adminFileContext = () => {
    const admin = context.session.require();
    return {
      userAgent: 'cloudbox-desktop',
      ip: 'desktop',
      actor: { type: 'admin' as const, id: admin.id },
    };
  };

  register(IPC.filesList, fileListSchema, async (input) => {
    return context.services.files.list(resolveUser(input.userId), input.path, adminFileContext());
  });

  register(IPC.filesDownload, fileDownloadSchema, async (input) => {
    const window = context.getWindow();
    if (window === null) {
      throw new Error('主窗口不可用');
    }

    const target = await context.services.files.openDownload(
      resolveUser(input.userId),
      input.path,
      adminFileContext(),
    );

    const selection = await dialog.showSaveDialog(window, {
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), target.name),
      buttonLabel: '保存',
    });

    if (selection.canceled || !selection.filePath) {
      return { saved: false };
    }

    try {
      await pipeline(
        createReadStream(target.absolutePath),
        createWriteStream(selection.filePath),
      );
    } catch (error) {
      await rm(selection.filePath, { force: true }).catch(() => {});
      throw error;
    }

    return { saved: true, fileName: path.basename(selection.filePath) };
  });

  register(IPC.systemCheckUpdate, z.undefined(), () => context.updateManager.check());

  register(IPC.systemUpdateStatus, z.undefined(), () => context.updateManager.status());

  register(IPC.systemDownloadUpdate, z.undefined(), () => context.updateManager.download());

  register(IPC.systemInstallUpdate, z.undefined(), () => context.updateManager.install());

  register(
    IPC.systemImportUpdate,
    z.object({
      name: z.string().min(1).max(255),
      data: z.union([z.instanceof(ArrayBuffer), z.instanceof(Uint8Array)]),
    }),
    async (input) => {
      const fileName = path.basename(input.name);
      if (!/\.exe$/i.test(fileName)) throw new Error('只接受 .exe 更新包');
      const filePath = path.join(context.updateManager.getDownloadDir(), `import-${randomUUID()}.exe`);
      const bytes = input.data instanceof ArrayBuffer ? new Uint8Array(input.data) : input.data;
      await writeFile(filePath, Buffer.from(bytes), { mode: 0o700 });
      try {
        return await context.updateManager.importPackage(filePath, fileName);
      } catch (error) {
        await rm(filePath, { force: true }).catch(() => {});
        throw error;
      }
    },
  );

  register(IPC.systemOpenExternal, z.object({ url: z.string().url() }), async (input) => {
    const url = new URL(input.url);
    if (url.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(url.hostname)) {
      throw new Error('只允许打开 GitHub 下载页面');
    }
    await shell.openExternal(url.toString());
    return null;
  });

  register(IPC.systemRateLimits, z.undefined(), () => listLimitedIps());

  register(IPC.systemClearRateLimit, z.object({ ip: z.string().min(1) }), (input) => {
    clearLimitedIp(input.ip);
    return null;
  });

  register(IPC.systemSecurityBans, z.undefined(), () => context.services.securityPolicy.listActive());

  register(IPC.systemClearSecurityBan, z.object({ id: z.number().int().positive() }), (input) => {
    context.services.securityPolicy.clear(input.id);
    return null;
  });

  register(IPC.systemSecurityCounts, z.undefined(), () => context.services.securityPolicy.listCounts());

  register(IPC.systemClearSecurityCount, z.object({ scope: z.enum(['ip', 'account', 'global']), target: z.string().min(1).max(200), feature: z.string().min(1).max(100) }), (input) => { context.services.securityPolicy.clearCount(input.scope, input.target, input.feature); return null; });

  register(IPC.systemClearAllSecurityCounts, z.undefined(), () => { context.services.securityPolicy.clearAllCounts(); return null; });

  register(IPC.announcementsList, z.undefined(), () => context.services.announcements.listAll());

  register(IPC.announcementsCreate, z.object({
    category: z.enum(['critical', 'warning', 'info']),
    audience: z.enum(['all', 'user']),
    targetUserId: z.number().int().positive().nullable().optional(),
    body: z.string().min(1).max(5_000),
  }), (input) => context.services.announcements.create(actor().id, input));

  register(IPC.announcementsDelete, z.number().int().positive(), (id) => {
    if (!context.services.announcements.delete(id)) throw new Error('公告不存在');
    return null;
  });

  register(IPC.systemTaskUsage, z.undefined(), () => ({ ...context.services.tasks.featureUsage(), overall: context.services.tasks.stats() }));
  register(IPC.systemDailyTraffic, z.object({ date: z.string().optional() }).optional(), (input) =>
    context.services.traffic.getDaily(input?.date));

  register(IPC.systemClearAllSecurityBans, z.undefined(), () => ({
    removed: context.services.securityPolicy.clearAll(),
  }));

  register(IPC.appInfo, z.undefined(), () => ({
    version: context.version,
    dataDir: context.dataDir,
    storageDir: context.storageRoot,
    pluginsDir: context.pluginsDir,
    isPackaged: app.isPackaged,
    isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE),
  }));

  register(IPC.appOpenDataDir, z.undefined(), async () => {
    const error = await shell.openPath(context.dataDir);
    if (error) throw new Error(error);
    return null;
  });

  register(IPC.appOpenStorageDir, z.undefined(), async () => {
    const error = await shell.openPath(context.storageRoot);
    if (error) throw new Error(error);
    return null;
  });

  register(IPC.appOpenPluginsDir, z.undefined(), async () => {
    const error = await shell.openPath(context.pluginsDir);
    if (error) throw new Error(error);
    return null;
  });

  register(IPC.appChooseDirectory, directoryKindSchema, async (input) => {
    const window = context.getWindow();
    if (window === null) throw new Error('主窗口不可用');

    const selection = await dialog.showOpenDialog(window, {
      title:
        input.kind === 'data'
          ? '选择系统数据目录'
          : input.kind === 'storage'
            ? '选择网盘文件目录'
            : '选择插件目录',
      defaultPath:
        input.kind === 'data'
          ? context.dataDir
          : input.kind === 'storage'
            ? context.storageRoot
            : context.pluginsDir,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '选择此目录',
    });

    if (selection.canceled || selection.filePaths.length === 0) {
      return { selected: false };
    }

    return { selected: true, path: selection.filePaths[0]! };
  });

  register(IPC.appChangeDirectory, changeDirectorySchema, async (input) => {
    await changeDirectory(context, input);
    return { restarting: true };
  });

  register(IPC.appGetStartup, z.undefined(), () => ({
    autoStart: context.services.settings.get('startup.autoStart'),
    startInTray: context.services.settings.get('startup.startInTray'),
  }));

  register(
    IPC.appSetStartup,
    z.object({ autoStart: z.boolean(), startInTray: z.boolean() }),
    (input) => {
      const admin = actor();
      if (input.autoStart && !isInstalledBuild()) {
        throw new Error('开机自启仅支持安装版，当前开发版或便携版不会注册系统启动项');
      }
      context.services.settings.set('startup.autoStart', input.autoStart, admin.id);
      context.services.settings.set('startup.startInTray', input.startInTray, admin.id);
      applyLoginItem(input.autoStart, input.startInTray);
      return input;
    },
  );

  register(IPC.appBackupDatabase, z.undefined(), async () => {
    const window = context.getWindow();
    if (window === null) throw new Error('主窗口不可用');

    const admin = actor();
    const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '');
    const selection = await dialog.showSaveDialog(window, {
      title: '备份数据库',
      defaultPath: path.join(app.getPath('documents'), `cloudbox-backup-${stamp}.db`),
      buttonLabel: '保存备份',
      filters: [{ name: 'SQLite 数据库', extensions: ['db'] }],
    });

    if (selection.canceled || !selection.filePath) {
      return { saved: false };
    }

    await context.services.db.backup(selection.filePath);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'database.backup',
      result: 'success',
      targetType: 'database',
      detail: { fileName: path.basename(selection.filePath) },
    });

    return { saved: true, fileName: path.basename(selection.filePath) };
  });

  register(IPC.pluginsList, z.undefined(), () => context.services.plugins.list());

  register(IPC.pluginsImport, z.undefined(), async () => {
    const window = context.getWindow();
    if (window === null) throw new Error('主窗口不可用');
    const selection = await dialog.showOpenDialog(window, {
      title: '导入插件（zip 或文件夹）',
      properties: ['openFile', 'openDirectory'],
      buttonLabel: '导入插件',
      filters: [{ name: '插件压缩包', extensions: ['zip'] }],
    });
    if (selection.canceled || selection.filePaths.length === 0) return null;
    const source = selection.filePaths[0]!;
    const admin = actor();
    const info = await stat(source);
    const result = info.isDirectory()
      ? await context.services.plugins.importFolder(source)
      : await context.services.plugins.importZip(source);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'plugin.import',
      result: 'success',
      targetType: 'plugin',
      targetPath: source,
    });
    return result;
  });

  register(
    IPC.pluginsSetEnabled,
    z.object({ name: z.string().min(1), enabled: z.boolean() }),
    async (input) => {
      const admin = actor();
      await context.services.plugins.setEnabled(input.name, input.enabled);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'plugin.toggle',
        result: 'success',
        targetType: 'plugin',
        targetId: input.name,
        detail: { enabled: input.enabled },
      });
      return context.services.plugins.list();
    },
  );

  register(
    IPC.pluginsSetAllowWebOverride,
    z.object({ name: z.string().min(1), allowed: z.boolean() }),
    (input) => {
      const admin = actor();
      context.services.plugins.setAllowWebOverride(input.name, input.allowed);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'plugin.web-override',
        result: 'success',
        targetType: 'plugin',
        targetId: input.name,
        detail: { allowed: input.allowed },
      });
      return context.services.plugins.list();
    },
  );

  register(IPC.pluginsOpenAdmin, z.object({ name: z.string().min(1).max(64) }), async (input) => {
    const plugin = context.services.plugins.list().find((entry) => entry.name === input.name);
    if (!plugin?.adminUiUrl) throw new Error('该插件没有配置管理页面');
    await shell.openExternal(plugin.adminUiUrl);
    return null;
  });

  register(IPC.pluginsGetConfig, z.object({ name: z.string().min(1).max(64) }), (input) => {
    return context.services.plugins.getConfig(input.name);
  });

  register(
    IPC.pluginsSetScopes,
    z.object({ name: z.string().min(1).max(64), scopes: z.array(z.string().max(64)).max(20) }),
    (input) => {
      const admin = actor();
      const result = context.services.plugins.setGrantedScopes(input.name, input.scopes);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'plugin.scopes',
        result: 'success',
        targetType: 'plugin',
        targetId: input.name,
        detail: { scopes: input.scopes },
      });
      return result;
    },
  );

  register(
    IPC.pluginsSetConfig,
    z.object({ name: z.string().min(1).max(64), config: z.record(z.string(), z.unknown()) }),
    async (input) => {
      const admin = actor();
      const config = await context.services.plugins.setConfig(input.name, input.config);
      context.services.audit.record({
        actorType: 'admin',
        actorId: admin.id,
        action: 'plugin.config',
        result: 'success',
        targetType: 'plugin',
        targetId: input.name,
        detail: { keys: Object.keys(input.config) },
      });
      return config;
    },
  );

  register(
    IPC.pluginsAdminRequest,
    z.object({
      name: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      path: z.string().min(1).max(2_048),
      body: z.unknown().optional(),
    }),
    async (input) => {
      const admin = actor();
      if (input.path.includes('..') || /[\r\n]/.test(input.path)) {
        throw new Error('插件管理接口路径不合法');
      }
      if (JSON.stringify(input.body ?? null).length > 256 * 1024) {
        throw new Error('插件管理请求体过大');
      }
      const response = await context.services.plugins.proxyAdmin(input.name, {
        method: input.method,
        path: input.path,
        body: input.body ?? null,
        admin: { id: admin.id, username: admin.username },
      });
      if (response === null) {
        return { status: 404, body: { code: 'PLUGIN_NOT_RUNNING', message: '插件未启用或未运行' } };
      }
      return { status: response.status, body: response.body };
    },
  );

  register(IPC.pluginsRemove, z.object({ name: z.string().min(1) }), async (input) => {
    const admin = actor();
    const result = await context.services.plugins.uninstall(input.name);
    context.services.audit.record({
      actorType: 'admin',
      actorId: admin.id,
      action: 'plugin.uninstall',
      result: 'success',
      targetType: 'plugin',
      targetId: input.name,
    });
    return result;
  });
}
