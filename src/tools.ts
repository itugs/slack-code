import { exec } from "child_process";
import { readFile, writeFile, readdir, mkdir, stat } from "fs/promises";
import { resolve, dirname } from "path";
import { homedir } from "os";
import type Anthropic from "@anthropic-ai/sdk";

const COMMAND_TIMEOUT = parseInt(process.env.COMMAND_TIMEOUT || "30") * 1000;

const BLOCKED_PATTERNS = [
  /rm\s+(-rf?|--recursive)\s+\/(?!\w)/,
  /shutdown/,
  /reboot/,
  /mkfs/,
  /dd\s+.*of=\/dev/,
];

function resolvePath(path: string, cwd: string): string {
  if (path.startsWith("~/")) {
    return resolve(homedir(), path.slice(2));
  }
  return resolve(cwd, path);
}

export const toolDefinitions: Anthropic.Tool[] = [
  {
    name: "bash",
    description:
      "Execute a shell command. Returns stdout and stderr. Use for running code, git, npm, etc.",
    input_schema: {
      type: "object" as const,
      properties: {
        command: {
          type: "string",
          description: "The shell command to execute",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "read_file",
    description: "Read the contents of a file at the given path.",
    input_schema: {
      type: "object" as const,
      properties: {
        path: {
          type: "string",
          description: "File path (absolute or relative to working directory)",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description:
      "Write content to a file. Creates parent directories if needed.",
    input_schema: {
      type: "object" as const,
      properties: {
        path: {
          type: "string",
          description: "File path (absolute or relative to working directory)",
        },
        content: {
          type: "string",
          description: "Content to write to the file",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "list_files",
    description: "List files and directories at the given path.",
    input_schema: {
      type: "object" as const,
      properties: {
        path: {
          type: "string",
          description:
            "Directory path (absolute or relative to working directory). Defaults to current directory.",
        },
      },
      required: [],
    },
  },
];

export async function executeTool(
  name: string,
  input: Record<string, string>,
  cwd: string
): Promise<string> {
  switch (name) {
    case "bash":
      return executeBash(input.command, cwd);
    case "read_file":
      return executeReadFile(input.path, cwd);
    case "write_file":
      return executeWriteFile(input.path, input.content, cwd);
    case "list_files":
      return executeListFiles(input.path || ".", cwd);
    default:
      return `Unknown tool: ${name}`;
  }
}

async function executeBash(command: string, cwd: string): Promise<string> {
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(command)) {
      return `⛔ Blocked: dangerous command pattern detected.`;
    }
  }

  return new Promise((resolve) => {
    exec(
      command,
      {
        cwd,
        timeout: COMMAND_TIMEOUT,
        maxBuffer: 1024 * 1024,
        shell: "/bin/zsh",
      },
      (error, stdout, stderr) => {
        let result = "";
        if (stdout) result += stdout;
        if (stderr) result += (result ? "\n" : "") + `[stderr] ${stderr}`;
        if (error && !stderr) result += `[error] ${error.message}`;
        resolve(result || "(no output)");
      }
    );
  });
}

async function executeReadFile(path: string, cwd: string): Promise<string> {
  try {
    const fullPath = resolvePath(path, cwd);
    const content = await readFile(fullPath, "utf-8");
    if (content.length > 100_000) {
      return content.slice(0, 100_000) + "\n... (truncated, file too large)";
    }
    return content;
  } catch (e: any) {
    return `Error reading file: ${e.message}`;
  }
}

async function executeWriteFile(
  path: string,
  content: string,
  cwd: string
): Promise<string> {
  try {
    const fullPath = resolvePath(path, cwd);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf-8");
    return `✅ Written to ${fullPath}`;
  } catch (e: any) {
    return `Error writing file: ${e.message}`;
  }
}

async function executeListFiles(path: string, cwd: string): Promise<string> {
  try {
    const fullPath = resolvePath(path, cwd);
    const entries = await readdir(fullPath);
    const details = await Promise.all(
      entries.map(async (entry) => {
        try {
          const s = await stat(resolve(fullPath, entry));
          return s.isDirectory() ? `📁 ${entry}/` : `📄 ${entry}`;
        } catch {
          return `   ${entry}`;
        }
      })
    );
    return details.join("\n") || "(empty directory)";
  } catch (e: any) {
    return `Error listing files: ${e.message}`;
  }
}
