import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { executeTool } from "../tools.js";
import { writeFile, mkdir, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";

const TEST_DIR = join(tmpdir(), "slack-code-test-" + Date.now());

beforeEach(async () => {
  await mkdir(TEST_DIR, { recursive: true });
});

afterEach(async () => {
  await rm(TEST_DIR, { recursive: true, force: true });
});

describe("tools - bash", () => {
  it("executes a simple command", async () => {
    const result = await executeTool("bash", { command: "echo hello" }, TEST_DIR);
    expect(result.trim()).toBe("hello");
  });

  it("returns stderr", async () => {
    const result = await executeTool("bash", { command: "echo err >&2" }, TEST_DIR);
    expect(result).toContain("stderr");
    expect(result).toContain("err");
  });

  it("blocks dangerous commands", async () => {
    const result = await executeTool("bash", { command: "rm -rf /" }, TEST_DIR);
    expect(result).toContain("Blocked");
  });

  it("blocks shutdown", async () => {
    const result = await executeTool("bash", { command: "shutdown now" }, TEST_DIR);
    expect(result).toContain("Blocked");
  });

  it("runs in specified cwd", async () => {
    const result = await executeTool("bash", { command: "pwd" }, TEST_DIR);
    expect(result.trim()).toBe(TEST_DIR);
  });
});

describe("tools - read_file", () => {
  it("reads a file", async () => {
    const filePath = join(TEST_DIR, "test.txt");
    await writeFile(filePath, "hello world");
    const result = await executeTool("read_file", { path: filePath }, TEST_DIR);
    expect(result).toBe("hello world");
  });

  it("reads relative path", async () => {
    await writeFile(join(TEST_DIR, "rel.txt"), "relative");
    const result = await executeTool("read_file", { path: "rel.txt" }, TEST_DIR);
    expect(result).toBe("relative");
  });

  it("returns error for missing file", async () => {
    const result = await executeTool("read_file", { path: "nope.txt" }, TEST_DIR);
    expect(result).toContain("not found");
  });
});

describe("tools - write_file", () => {
  it("writes a file", async () => {
    const filePath = join(TEST_DIR, "out.txt");
    const result = await executeTool("write_file", { path: filePath, content: "written" }, TEST_DIR);
    expect(result).toContain("✅");
    const read = await executeTool("read_file", { path: filePath }, TEST_DIR);
    expect(read).toBe("written");
  });

  it("creates parent directories", async () => {
    const filePath = join(TEST_DIR, "sub", "dir", "file.txt");
    const result = await executeTool("write_file", { path: filePath, content: "deep" }, TEST_DIR);
    expect(result).toContain("✅");
  });
});

describe("tools - list_files", () => {
  it("lists files in directory", async () => {
    await writeFile(join(TEST_DIR, "a.txt"), "a");
    await mkdir(join(TEST_DIR, "subdir"));
    const result = await executeTool("list_files", { path: TEST_DIR }, TEST_DIR);
    expect(result).toContain("a.txt");
    expect(result).toContain("subdir");
  });

  it("returns error for missing directory", async () => {
    const result = await executeTool("list_files", { path: "/nonexistent_dir_xyz" }, TEST_DIR);
    expect(result).toContain("not found");
  });
});
