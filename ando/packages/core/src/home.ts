import { chmodSync, existsSync, lstatSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AndoError } from '@ando/protocol';
import { ConfigSchema } from './config.js';
import { sha256Hex, writeYamlAtomic } from './fs/atomic.js';

const MAX_SOCKET_ROOT_PATH = 90;

export class AndoHome {
  readonly agents: string;
  readonly archive: string;
  readonly skills: string;
  readonly mcp: string;
  readonly memory: string;
  readonly sessions: string;
  readonly logs: string;
  readonly run: string;
  readonly dbPath: string;
  readonly configPath: string;

  static resolve(env: NodeJS.ProcessEnv = process.env): AndoHome {
    const fromEnv = env['ANDO_HOME'];
    return new AndoHome(fromEnv !== undefined && fromEnv !== '' ? fromEnv : path.join(os.homedir(), '.ando'));
  }

  constructor(readonly root: string) {
    this.agents = path.join(root, 'agents');
    this.archive = path.join(root, 'archive');
    this.skills = path.join(root, 'skills');
    this.mcp = path.join(root, 'mcp');
    this.memory = path.join(root, 'memory');
    this.sessions = path.join(root, 'sessions');
    this.logs = path.join(root, 'logs');
    this.run = path.join(root, 'run');
    this.dbPath = path.join(root, 'ando.db');
    this.configPath = path.join(root, 'config.yaml');
  }

  /**
   * The supervisor endpoint: on win32 the named pipe `\\.\pipe\ando-<sha256(root), 16 hex>` (no file, so no
   * directory); elsewhere `<run>/supervisor.sock`, or a tmpdir socket when that path is too long for `sun_path`.
   */
  socketPath(platform: NodeJS.Platform = process.platform): string {
    if (platform === 'win32') return `\\\\.\\pipe\\ando-${sha256Hex(this.root).slice(0, 16)}`;
    const inRun = path.join(this.run, 'supervisor.sock');
    if (inRun.length <= MAX_SOCKET_ROOT_PATH) return inRun;
    // Keyed by the root so two homes with long roots never share a socket.
    return path.join(os.tmpdir(), `ando-${process.getuid?.() ?? 'user'}`, `${sha256Hex(this.root).slice(0, 8)}.sock`);
  }

  init(): { created: string[] } {
    const created: string[] = [];
    const dirs = [
      this.root,
      this.agents,
      this.archive,
      this.skills,
      this.mcp,
      this.memory,
      this.sessions,
      this.logs,
      this.run,
    ];
    // A named pipe (win32) has no directory to create or verify.
    const sockDir = process.platform === 'win32' ? null : path.dirname(this.socketPath());
    if (sockDir !== null) dirs.push(sockDir);
    for (const dir of dirs) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        created.push(dir);
      }
      if (dir === sockDir && dir !== this.run) verifyPrivateDir(dir);
    }
    if (!existsSync(this.configPath)) {
      writeYamlAtomic(this.configPath, ConfigSchema.parse({ schema_version: 1 }));
      created.push(this.configPath);
    }
    return { created };
  }
}

/** The tmpdir socket dir lives in a shared location: it must be ours. Too-permissive modes on our own dir are tightened to 0o700. */
function verifyPrivateDir(dir: string): void {
  const st = lstatSync(dir);
  const uid = process.getuid?.();
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) {
    throw new AndoError('E_VALIDATION', `socket directory ${dir} is not owned by you or is group/world accessible`, {
      path: dir,
    });
  }
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
}
