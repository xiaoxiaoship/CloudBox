import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import ssh2 from 'ssh2';
import type { Connection, Server as SshServerType } from 'ssh2';

const { Server: SshServer, utils: sshUtils } = ssh2;

export interface SshStubOptions {
  username?: string;
  password?: string;
  port?: number;
}

export interface SshStub {
  host: string;
  port: number;
  username: string;
  password: string;
  privateKey: string;
  publicKey: string;
  resizes: Array<{ cols: number; rows: number }>;
  connections: number;
  close: () => Promise<void>;
  restartWithNewHostKey: () => Promise<void>;
}

/**
 * Local ssh2 Server used by integration tests. It deliberately accepts any
 * public key for the configured user and implements a tiny shell/exec protocol.
 */
export async function startSshStub(options: SshStubOptions = {}): Promise<SshStub> {
  const username = options.username ?? 'tester';
  const password = options.password ?? 'stub-password';
  const resizes: Array<{ cols: number; rows: number }> = [];
  const connections = new Set<Connection>();
  let connectionCount = 0;
  let hostKeys = sshUtils.generateKeyPairSync('ed25519');
  let server: SshServerType | null = null;
  let port = options.port ?? 0;

  const start = async (): Promise<void> => {
    const instance = new SshServer({ hostKeys: [hostKeys.private] }, (client: Connection) => {
      connections.add(client);
      connectionCount += 1;
      client.on('error', () => {});
      client.on('close', () => { connections.delete(client); });
      client.on('authentication', (ctx) => {
        if (ctx.username !== username) {
          ctx.reject();
          return;
        }
        if (ctx.method === 'password' && ctx.password === password) {
          ctx.accept();
          return;
        }
        if (ctx.method === 'publickey') {
          ctx.accept();
          return;
        }
        ctx.reject(['password', 'publickey']);
      });
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('pty', (acceptPty) => {
            acceptPty?.();
          });
          session.on('window-change', (acceptWindow, _rejectWindow, info) => {
            resizes.push({ cols: info.cols, rows: info.rows });
            acceptWindow?.();
          });
          session.on('shell', (acceptShell) => {
            const stream = acceptShell();
            stream.write('stub-shell-ready\r\n');
            let buffer = '';
            const onData = (chunk: Buffer | string): void => {
              buffer += chunk.toString();
              let match = /^([^\r\n]*)[\r\n]/.exec(buffer);
              while (match !== null) {
                const line = match[1] ?? '';
                buffer = buffer.slice(match[0].length);
                if (line.trim() === 'exit') {
                  stream.write('BYE\r\n');
                  stream.exit(0);
                  stream.end();
                  return;
                }
                stream.write(`ECHO:${line}\r\n`);
                match = /^([^\r\n]*)[\r\n]/.exec(buffer);
              }
            };
            stream.on('data', onData);
            stream.stderr.on('data', () => {});
            stream.on('error', () => {});
          });
          session.on('exec', (acceptExec, _rejectExec, info) => {
            const stream = acceptExec();
            const command = info.command;
            let timer: NodeJS.Timeout | null = null;
            stream.on('error', () => {});
            stream.on('close', () => {
              if (timer !== null) clearTimeout(timer);
            });
            const finish = (stdout: string, stderr: string, code: number): void => {
              try {
                if (stdout !== '') stream.write(stdout);
                if (stderr !== '') stream.stderr.write(stderr);
                stream.exit(code);
                stream.end();
              } catch {
                // The client may have timed out and closed the channel.
              }
            };
            if (command.startsWith('echo ')) {
              finish(`${command.slice(5)}\n`, '', 0);
              return;
            }
            if (command === 'stderr') {
              finish('', 'stub-stderr\n', 3);
              return;
            }
            if (command === 'whoami') {
              finish(`${username}\n`, '', 0);
              return;
            }
            if (command.startsWith('sleep ')) {
              const ms = Math.max(0, Number(command.slice(6)) || 0);
              timer = setTimeout(() => finish(`slept-${ms}\n`, '', 0), ms);
              return;
            }
            finish(`exec:${command}\n`, '', 0);
          });
        });
      });
    });
    server = instance;
    instance.on('error', () => {});
    instance.listen(port, '127.0.0.1');
    await once(instance, 'listening');
    port = (instance.address() as AddressInfo).port;
  };

  await start();

  return {
    host: '127.0.0.1',
    get port() { return port; },
    username,
    password,
    get privateKey() { return hostKeys.private; },
    get publicKey() { return hostKeys.public; },
    resizes,
    get connections() { return connectionCount; },
    async close() {
      for (const client of connections) client.end();
      connections.clear();
      const instance = server;
      server = null;
      if (instance === null) return;
      await new Promise<void>((resolve) => {
        instance.close(() => resolve());
        // ssh2 Server has no closeAllConnections; clients were ended above.
        setTimeout(resolve, 500).unref?.();
      });
    },
    async restartWithNewHostKey() {
      for (const client of connections) client.end();
      connections.clear();
      const instance = server;
      server = null;
      if (instance !== null) {
        await new Promise<void>((resolve) => {
          instance.close(() => resolve());
          setTimeout(resolve, 500).unref?.();
        });
      }
      hostKeys = sshUtils.generateKeyPairSync('ed25519');
      await start();
    },
  };
}
