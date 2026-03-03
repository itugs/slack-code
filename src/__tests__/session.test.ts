import { describe, it, expect, beforeEach } from "vitest";
import { getSession, setCwd, clearSession } from "../session.js";

describe("session", () => {
  beforeEach(() => {
    clearSession("test-thread");
  });

  it("creates a new session with default cwd", () => {
    const session = getSession("test-thread");
    expect(session.messages).toEqual([]);
    expect(session.cwd).toBeTruthy();
    expect(session.lastActivity).toBeGreaterThan(0);
  });

  it("returns same session for same thread", () => {
    const s1 = getSession("test-thread");
    s1.messages.push({ role: "user", content: "hello" });
    const s2 = getSession("test-thread");
    expect(s2.messages).toHaveLength(1);
  });

  it("different threads get different sessions", () => {
    const s1 = getSession("thread-1");
    const s2 = getSession("thread-2");
    s1.messages.push({ role: "user", content: "hello" });
    expect(s2.messages).toHaveLength(0);
    clearSession("thread-1");
    clearSession("thread-2");
  });

  it("setCwd changes working directory", () => {
    const cwd = setCwd("test-thread", "/tmp");
    expect(cwd).toBe("/tmp");
    const session = getSession("test-thread");
    expect(session.cwd).toBe("/tmp");
  });

  it("setCwd resolves relative paths", () => {
    setCwd("test-thread", "/home/user");
    const cwd = setCwd("test-thread", "projects");
    expect(cwd).toBe("/home/user/projects");
  });

  it("setCwd resolves ~ paths", () => {
    const cwd = setCwd("test-thread", "~/Desktop");
    expect(cwd).toContain("Desktop");
    expect(cwd).not.toContain("~");
  });

  it("clearSession removes the session", () => {
    getSession("test-thread");
    clearSession("test-thread");
    const session = getSession("test-thread");
    expect(session.messages).toHaveLength(0);
  });
});
