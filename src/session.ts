import type Anthropic from "@anthropic-ai/sdk";
import { homedir } from "os";
import { resolve, isAbsolute } from "path";
import { existsSync } from "fs";

export interface Session {
  messages: Anthropic.MessageParam[];
  cwd: string;
  lastActivity: number;
}

export interface SessionStats {
  totalSessions: number;
  activeSessions: number;
  oldestActivity: number;
}

// Session management with TTL cleanup
class SessionManager {
  private sessions = new Map<string, Session>();
  private readonly SESSION_TTL = 2 * 60 * 60 * 1000; // 2 hours
  private readonly CLEANUP_INTERVAL = 10 * 60 * 1000; // 10 minutes
  private cleanupTimer?: NodeJS.Timeout;

  constructor() {
    this.startCleanupTimer();
  }

  private startCleanupTimer(): void {
    this.cleanupTimer = setInterval(() => {
      this.cleanupExpiredSessions();
    }, this.CLEANUP_INTERVAL);
  }

  private cleanupExpiredSessions(): void {
    const now = Date.now();
    let cleaned = 0;
    
    for (const [key, session] of this.sessions.entries()) {
      if (now - session.lastActivity > this.SESSION_TTL) {
        this.sessions.delete(key);
        cleaned++;
      }
    }
    
    if (cleaned > 0) {
      console.log(`🧹 Cleaned up ${cleaned} expired sessions`);
    }
  }

  getSession(threadTs: string): Session {
    if (!threadTs || typeof threadTs !== 'string') {
      throw new Error('Invalid thread timestamp');
    }

    let session = this.sessions.get(threadTs);
    if (!session) {
      session = {
        messages: [],
        cwd: this.getDefaultCwd(),
        lastActivity: Date.now(),
      };
      this.sessions.set(threadTs, session);
      console.log(`📝 Created new session for thread ${threadTs}`);
    }
    
    session.lastActivity = Date.now();
    return session;
  }

  setCwd(threadTs: string, newCwd: string): string {
    if (!threadTs || typeof threadTs !== 'string') {
      throw new Error('Invalid thread timestamp');
    }
    
    if (!newCwd || typeof newCwd !== 'string') {
      throw new Error('Invalid directory path');
    }

    const session = this.getSession(threadTs);
    const resolvedPath = this.resolvePath(newCwd, session.cwd);
    
    // Validate that the directory exists (optional safety check)
    if (!existsSync(resolvedPath)) {
      console.warn(`⚠️ Directory does not exist: ${resolvedPath}`);
    }
    
    const oldCwd = session.cwd;
    session.cwd = resolvedPath;
    
    console.log(`📂 Changed directory: ${oldCwd} → ${resolvedPath}`);
    return session.cwd;
  }

  clearSession(threadTs: string): boolean {
    if (!threadTs || typeof threadTs !== 'string') {
      throw new Error('Invalid thread timestamp');
    }

    const deleted = this.sessions.delete(threadTs);
    if (deleted) {
      console.log(`🗑️ Cleared session for thread ${threadTs}`);
    }
    return deleted;
  }

  getStats(): SessionStats {
    const now = Date.now();
    let oldestActivity = now;
    
    for (const session of this.sessions.values()) {
      if (session.lastActivity < oldestActivity) {
        oldestActivity = session.lastActivity;
      }
    }
    
    return {
      totalSessions: this.sessions.size,
      activeSessions: this.sessions.size,
      oldestActivity,
    };
  }

  private getDefaultCwd(): string {
    const dir = process.env.DEFAULT_WORK_DIR || "~/dev";
    return this.resolvePath(dir, homedir());
  }

  private resolvePath(path: string, basePath: string): string {
    if (path.startsWith("~/")) {
      return resolve(homedir(), path.slice(2));
    } else if (isAbsolute(path)) {
      return resolve(path);
    } else {
      return resolve(basePath, path);
    }
  }

  stop(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
    this.sessions.clear();
    console.log("🛑 Session manager stopped");
  }
}

// Global session manager instance
const sessionManager = new SessionManager();

// Exported functions (maintaining backward compatibility)
export function getSession(threadTs: string): Session {
  return sessionManager.getSession(threadTs);
}

export function setCwd(threadTs: string, newCwd: string): string {
  return sessionManager.setCwd(threadTs, newCwd);
}

export function clearSession(threadTs: string): boolean {
  return sessionManager.clearSession(threadTs);
}

export function getSessionStats(): SessionStats {
  return sessionManager.getStats();
}

// Graceful shutdown
export function stopSessionManager(): void {
  sessionManager.stop();
}