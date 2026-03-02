import type Anthropic from "@anthropic-ai/sdk";
import { homedir } from "os";
import { resolve } from "path";

interface Session {
  messages: Anthropic.MessageParam[];
  cwd: string;
  lastActivity: number;
}

const sessions = new Map<string, Session>();
const SESSION_TTL = 2 * 60 * 60 * 1000; // 2 hours

function defaultCwd(): string {
  const dir = process.env.DEFAULT_WORK_DIR || "~/dev";
  if (dir.startsWith("~/")) {
    return resolve(homedir(), dir.slice(2));
  }
  return resolve(dir);
}

export function getSession(threadTs: string): Session {
  let session = sessions.get(threadTs);
  if (!session) {
    session = {
      messages: [],
      cwd: defaultCwd(),
      lastActivity: Date.now(),
    };
    sessions.set(threadTs, session);
  }
  session.lastActivity = Date.now();
  return session;
}

export function setCwd(threadTs: string, newCwd: string): string {
  const session = getSession(threadTs);
  if (newCwd.startsWith("~/")) {
    newCwd = resolve(homedir(), newCwd.slice(2));
  } else if (!newCwd.startsWith("/")) {
    newCwd = resolve(session.cwd, newCwd);
  }
  session.cwd = newCwd;
  return session.cwd;
}

export function clearSession(threadTs: string): void {
  sessions.delete(threadTs);
}

// Cleanup old sessions periodically
setInterval(() => {
  const now = Date.now();
  for (const [key, session] of sessions) {
    if (now - session.lastActivity > SESSION_TTL) {
      sessions.delete(key);
    }
  }
}, 10 * 60 * 1000);
