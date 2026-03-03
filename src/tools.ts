import { exec } from "child_process";
import { readFile, writeFile, readdir, mkdir, stat, access } from "fs/promises";
import { resolve, dirname, basename, extname } from "path";
import { homedir } from "os";
import type Anthropic from "@anthropic-ai/sdk";

// Configuration
const COMMAND_TIMEOUT = parseInt(process.env.COMMAND_TIMEOUT || "30") * 1000;
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE || "100") * 1000; // 100KB
const MAX_OUTPUT_LENGTH = parseInt(process.env.MAX_OUTPUT_LENGTH || "10000");

// Security: Blocked command patterns
const BLOCKED_PATTERNS = [
  /rm\s+(-rf?|--recursive)\s+\/(?!\w)/,
  /shutdown/,
  /reboot/,
  /mkfs/,
  /dd\s+.*of=\/dev/,
  /sudo\s+rm/,
  /sudo\s+shutdown/,
  /sudo\s+reboot/,
  /format\s+[A-Z]:/i, // Windows format command
] as const;

// File type detection for better handling
const BINARY_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.pdf', '.zip', '.tar', '.gz',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.iso'
]);

export interface ToolResult {
  success: boolean;
  output: string;
  error?: string;
  metadata?: Record<string, unknown>;
}

export interface ToolExecutionContext {
  cwd: string;
  userId?: string;
  threadTs?: string;
}

class ToolExecutor {
  private resolveRelativePath(path: string, cwd: string): string {
    if (path.startsWith("~/")) {
      return resolve(homedir(), path.slice(2));
    }
    return resolve(cwd, path);
  }

  private truncateOutput(output: string, maxLength: number = MAX_OUTPUT_LENGTH): string {
    if (output.length <= maxLength) {
      return output;
    }
    
    const truncated = output.slice(0, maxLength);
    const truncatedLines = truncated.split('\n').length;
    return `${truncated}\n... (truncated: ${output.length - maxLength} more chars, ~${output.split('\n').length - truncatedLines} more lines)`;
  }

  private isCommandBlocked(command: string): boolean {
    return BLOCKED_PATTERNS.some(pattern => pattern.test(command));
  }

  private isBinaryFile(filePath: string): boolean {
    const ext = extname(filePath).toLowerCase();
    return BINARY_EXTENSIONS.has(ext);
  }

  async executeBash(command: string, context: ToolExecutionContext): Promise<ToolResult> {
    try {
      if (!command?.trim()) {
        return {
          success: false,
          output: "",
          error: "Empty command provided"
        };
      }

      if (this.isCommandBlocked(command)) {
        console.warn(`⛔ Blocked dangerous command: ${command}`);
        return {
          success: false,
          output: "",
          error: "⛔ Blocked: dangerous command pattern detected."
        };
      }

      console.log(`🔧 Executing command: ${command} (cwd: ${context.cwd})`);

      return new Promise((resolve) => {
        exec(
          command,
          {
            cwd: context.cwd,
            timeout: COMMAND_TIMEOUT,
            maxBuffer: 1024 * 1024, // 1MB
            shell: "/bin/zsh",
            env: { ...process.env, PWD: context.cwd },
          },
          (error, stdout, stderr) => {
            const hasOutput = stdout || stderr;
            let output = "";
            
            if (stdout) {
              output += stdout;
            }
            if (stderr) {
              output += (output ? "\n" : "") + `[stderr] ${stderr}`;
            }
            
            if (error) {
              console.warn(`⚠️ Command failed with code ${error.code}: ${command}`);
              if (!stderr && error.message) {
                output += (output ? "\n" : "") + `[error] ${error.message}`;
              }
              
              resolve({
                success: false,
                output: this.truncateOutput(output || "(no output)"),
                error: error.message,
                metadata: { 
                  exitCode: error.code, 
                  signal: error.signal,
                  killed: error.killed 
                }
              });
            } else {
              console.log(`✅ Command completed: ${command}`);
              resolve({
                success: true,
                output: this.truncateOutput(output || "(no output)"),
                metadata: { exitCode: 0 }
              });
            }
          }
        );
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ Bash execution error:`, error);
      return {
        success: false,
        output: "",
        error: `Failed to execute command: ${errorMessage}`
      };
    }
  }

  async executeReadFile(filePath: string, context: ToolExecutionContext): Promise<ToolResult> {
    try {
      if (!filePath?.trim()) {
        return {
          success: false,
          output: "",
          error: "Empty file path provided"
        };
      }

      const fullPath = this.resolveRelativePath(filePath, context.cwd);
      
      // Security check: ensure we're not reading outside reasonable bounds
      if (fullPath.includes('..') && !fullPath.startsWith(homedir())) {
        return {
          success: false,
          output: "",
          error: "Access denied: file path contains suspicious patterns"
        };
      }

      // Check if file exists and get stats
      try {
        await access(fullPath);
        const stats = await stat(fullPath);
        
        if (stats.isDirectory()) {
          return {
            success: false,
            output: "",
            error: `Path is a directory, not a file: ${fullPath}`
          };
        }

        if (stats.size > MAX_FILE_SIZE * 1000) {
          return {
            success: false,
            output: "",
            error: `File too large: ${Math.round(stats.size / 1000)}KB > ${MAX_FILE_SIZE}KB limit`
          };
        }
      } catch {
        return {
          success: false,
          output: "",
          error: `File not found: ${fullPath}`
        };
      }

      // Check for binary files
      if (this.isBinaryFile(fullPath)) {
        return {
          success: false,
          output: "",
          error: `Cannot read binary file: ${basename(fullPath)}`
        };
      }

      const content = await readFile(fullPath, "utf-8");
      console.log(`📖 Read file: ${fullPath} (${content.length} chars)`);

      return {
        success: true,
        output: this.truncateOutput(content),
        metadata: { 
          filePath: fullPath, 
          size: content.length,
          lines: content.split('\n').length
        }
      };

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ Read file error:`, error);
      return {
        success: false,
        output: "",
        error: `Error reading file: ${errorMessage}`
      };
    }
  }

  async executeWriteFile(
    filePath: string, 
    content: string, 
    context: ToolExecutionContext
  ): Promise<ToolResult> {
    try {
      if (!filePath?.trim()) {
        return {
          success: false,
          output: "",
          error: "Empty file path provided"
        };
      }

      if (typeof content !== 'string') {
        return {
          success: false,
          output: "",
          error: "Content must be a string"
        };
      }

      const fullPath = this.resolveRelativePath(filePath, context.cwd);
      const dirPath = dirname(fullPath);

      // Create parent directories if needed
      await mkdir(dirPath, { recursive: true });

      await writeFile(fullPath, content, "utf-8");
      
      const stats = await stat(fullPath);
      console.log(`📝 Wrote file: ${fullPath} (${stats.size} bytes)`);

      return {
        success: true,
        output: `✅ Written to ${fullPath}`,
        metadata: { 
          filePath: fullPath, 
          size: stats.size,
          lines: content.split('\n').length
        }
      };

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ Write file error:`, error);
      return {
        success: false,
        output: "",
        error: `Error writing file: ${errorMessage}`
      };
    }
  }

  async executeListFiles(dirPath: string, context: ToolExecutionContext): Promise<ToolResult> {
    try {
      const fullPath = this.resolveRelativePath(dirPath || ".", context.cwd);

      try {
        await access(fullPath);
        const dirStats = await stat(fullPath);
        
        if (!dirStats.isDirectory()) {
          return {
            success: false,
            output: "",
            error: `Path is not a directory: ${fullPath}`
          };
        }
      } catch {
        return {
          success: false,
          output: "",
          error: `Directory not found: ${fullPath}`
        };
      }

      const entries = await readdir(fullPath);
      
      if (entries.length === 0) {
        return {
          success: true,
          output: "(empty directory)",
          metadata: { dirPath: fullPath, count: 0 }
        };
      }

      // Get detailed info for each entry
      const details = await Promise.allSettled(
        entries.map(async (entry) => {
          try {
            const entryPath = resolve(fullPath, entry);
            const stats = await stat(entryPath);
            const size = stats.isFile() ? ` (${Math.round(stats.size / 1024)}KB)` : "";
            return stats.isDirectory() ? `📁 ${entry}/` : `📄 ${entry}${size}`;
          } catch {
            return `❓ ${entry}`;
          }
        })
      );

      const result = details
        .map(result => result.status === 'fulfilled' ? result.value : '❌ (error)')
        .join("\n");

      console.log(`📂 Listed directory: ${fullPath} (${entries.length} items)`);

      return {
        success: true,
        output: result,
        metadata: { 
          dirPath: fullPath, 
          count: entries.length 
        }
      };

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ List files error:`, error);
      return {
        success: false,
        output: "",
        error: `Error listing files: ${errorMessage}`
      };
    }
  }
}

// Global tool executor instance
const toolExecutor = new ToolExecutor();

// Tool definitions for Anthropic SDK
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

// Main execution function
export async function executeTool(
  name: string,
  input: Record<string, string>,
  cwd: string,
  metadata?: { userId?: string; threadTs?: string }
): Promise<string> {
  const context: ToolExecutionContext = {
    cwd,
    ...metadata,
  };

  let result: ToolResult;

  switch (name) {
    case "bash":
      result = await toolExecutor.executeBash(input.command, context);
      break;
    case "read_file":
      result = await toolExecutor.executeReadFile(input.path, context);
      break;
    case "write_file":
      result = await toolExecutor.executeWriteFile(input.path, input.content, context);
      break;
    case "list_files":
      result = await toolExecutor.executeListFiles(input.path || ".", context);
      break;
    default:
      console.error(`❌ Unknown tool: ${name}`);
      return `Unknown tool: ${name}`;
  }

  // Log tool execution result
  if (result.success) {
    console.log(`✅ Tool ${name} completed successfully`);
  } else {
    console.warn(`⚠️ Tool ${name} failed: ${result.error}`);
  }

  return result.error ? `❌ ${result.error}` : result.output;
}

// For testing: export blocked patterns checker
export function isCommandBlocked(command: string): boolean {
  return BLOCKED_PATTERNS.some(pattern => pattern.test(command));
}