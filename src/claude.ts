import Anthropic from "@anthropic-ai/sdk";
import { toolDefinitions, executeTool } from "./tools.js";
import { getSession } from "./session.js";
import type { SlackStreamer } from "./stream.js";

// Configuration
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514";
const MAX_TURNS = parseInt(process.env.MAX_TURNS || "20");
const MAX_TOKENS = parseInt(process.env.MAX_TOKENS || "4096");
const MAX_HISTORY_MESSAGES = 40;

const SYSTEM_PROMPT = `You are a coding assistant running on the user's machine via Slack.
You have access to the filesystem and can execute shell commands.
You are working in the directory shown in each message.

Guidelines:
- Be concise. Slack messages should be readable.
- Use tools to explore, read, write files and run commands.
- When writing code, write the actual files — don't just show code blocks unless asked.
- If a command fails, try to fix it yourself.
- For long outputs, summarize the key parts.
- Use Korean if the user writes in Korean.`;

export interface ToolExecution {
  tool: string;
  input: Record<string, string>;
  output: string;
  success: boolean;
  error?: string;
}

export interface ChatStreamStats {
  turns: number;
  toolExecutions: number;
  errors: number;
  tokensUsed?: number;
}

class ClaudeStreamer {
  private client: Anthropic;
  private stats: ChatStreamStats = {
    turns: 0,
    toolExecutions: 0,
    errors: 0,
  };

  constructor() {
    this.client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
    });

    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error("ANTHROPIC_API_KEY environment variable is required");
    }

    console.log(`🧠 Claude initialized with model: ${MODEL}`);
  }

  async chatStream(
    threadTs: string,
    userMessage: string,
    streamer: SlackStreamer,
    metadata?: { userId?: string }
  ): Promise<ToolExecution[]> {
    if (!threadTs || !userMessage || !streamer) {
      throw new Error("Invalid parameters for chat stream");
    }

    console.log(`🎯 Starting chat stream for thread ${threadTs}`);
    console.log(`📝 User message: ${userMessage.slice(0, 100)}${userMessage.length > 100 ? '...' : ''}`);

    const toolExecutions: ToolExecution[] = [];
    
    try {
      const session = getSession(threadTs);
      
      // Add user message to history
      session.messages.push({
        role: "user",
        content: `[cwd: ${session.cwd}]\n${userMessage}`,
      });

      // Trim message history if too long
      if (session.messages.length > MAX_HISTORY_MESSAGES) {
        const removedCount = session.messages.length - MAX_HISTORY_MESSAGES;
        session.messages = session.messages.slice(-MAX_HISTORY_MESSAGES);
        console.log(`✂️ Trimmed ${removedCount} old messages from history`);
      }

      let turns = 0;

      while (turns < MAX_TURNS) {
        turns++;
        this.stats.turns++;

        console.log(`🔄 Starting turn ${turns}/${MAX_TURNS}`);

        try {
          const stream = this.client.messages.stream({
            model: MODEL,
            max_tokens: MAX_TOKENS,
            system: SYSTEM_PROMPT,
            tools: toolDefinitions,
            messages: session.messages,
          });

          // Handle streaming text deltas
          stream.on("text", async (textDelta: string) => {
            try {
              await streamer.append(textDelta);
            } catch (error) {
              console.error("❌ Error appending stream text:", error);
              this.stats.errors++;
            }
          });

          // Handle streaming errors
          stream.on("error", (error) => {
            console.error("❌ Claude streaming error:", error);
            this.stats.errors++;
          });

          const finalMessage = await stream.finalMessage();

          if (!finalMessage || !finalMessage.content) {
            throw new Error("Empty response from Claude");
          }

          // Track token usage if available
          if (finalMessage.usage) {
            this.stats.tokensUsed = (this.stats.tokensUsed || 0) + 
              finalMessage.usage.input_tokens + finalMessage.usage.output_tokens;
          }

          console.log(`📥 Received message with ${finalMessage.content.length} content blocks`);

          // Save assistant message to history
          session.messages.push({
            role: "assistant",
            content: finalMessage.content as Anthropic.ContentBlockParam[],
          });

          // Execute tools if any
          const toolResults: Anthropic.ToolResultBlockParam[] = [];

          for (const block of finalMessage.content) {
            if (block.type === "tool_use") {
              this.stats.toolExecutions++;
              
              const input = block.input as Record<string, string>;
              const toolLabel = this.formatToolLabel(block.name, input);

              try {
                console.log(`🔧 Executing tool: ${toolLabel}`);
                await streamer.postStatus(`🔧 \`${toolLabel}\``);

                const output = await executeTool(
                  block.name, 
                  input, 
                  session.cwd,
                  { threadTs, userId: metadata?.userId }
                );

                const toolExecution: ToolExecution = {
                  tool: block.name,
                  input,
                  output,
                  success: !output.startsWith('❌'),
                  error: output.startsWith('❌') ? output.slice(2) : undefined,
                };

                toolExecutions.push(toolExecution);

                // Stream a preview of the tool output
                const preview = this.formatToolOutput(output);
                if (preview) {
                  await streamer.append(`\n\`\`\`\n${preview}\n\`\`\`\n`);
                }

                console.log(`✅ Tool executed: ${toolLabel} (${output.length} chars)`);

                // Prepare tool result for next turn
                toolResults.push({
                  type: "tool_result",
                  tool_use_id: block.id,
                  content: output.slice(0, 50_000), // Limit tool result size
                });

              } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                console.error(`❌ Tool execution failed: ${toolLabel}`, error);
                this.stats.errors++;

                const toolExecution: ToolExecution = {
                  tool: block.name,
                  input,
                  output: "",
                  success: false,
                  error: errorMessage,
                };

                toolExecutions.push(toolExecution);

                // Add error result
                toolResults.push({
                  type: "tool_result",
                  tool_use_id: block.id,
                  content: `Error: ${errorMessage}`,
                  is_error: true,
                });
              }
            }
          }

          // Check if we should continue
          if (finalMessage.stop_reason === "end_turn" || toolResults.length === 0) {
            console.log(`🏁 Conversation ended after ${turns} turns (${finalMessage.stop_reason})`);
            break;
          }

          // Continue with tool results
          session.messages.push({ 
            role: "user", 
            content: toolResults 
          });

        } catch (error) {
          console.error(`❌ Error in turn ${turns}:`, error);
          this.stats.errors++;
          
          const errorMessage = error instanceof Error ? error.message : String(error);
          await streamer.append(`\n❌ Error: ${errorMessage}\n`);
          
          // Don't retry on authentication or quota errors
          if (errorMessage.includes('authentication') || errorMessage.includes('quota')) {
            throw error;
          }
          
          break;
        }
      }

      if (turns >= MAX_TURNS) {
        console.log("⚠️ Reached maximum turn limit");
        await streamer.append(
          "\n⚠️ Reached maximum conversation turns. Send a follow-up to continue."
        );
      }

      console.log(`📊 Chat completed: ${turns} turns, ${toolExecutions.length} tool executions`);
      return toolExecutions;

    } catch (error) {
      console.error("❌ Chat stream error:", error);
      this.stats.errors++;
      throw error;
    }
  }

  private formatToolLabel(toolName: string, input: Record<string, string>): string {
    switch (toolName) {
      case "bash":
        return input.command || "bash";
      case "read_file":
      case "write_file":
      case "list_files":
        return `${toolName}(${input.path || "."})`;
      default:
        return toolName;
    }
  }

  private formatToolOutput(output: string): string {
    if (!output) return "(no output)";
    
    // Truncate very long outputs for streaming
    const maxPreviewLength = 500;
    if (output.length > maxPreviewLength) {
      const truncated = output.slice(0, maxPreviewLength);
      const lines = output.split('\n').length;
      const previewLines = truncated.split('\n').length;
      return `${truncated}\n... (${output.length - maxPreviewLength} more chars, ~${lines - previewLines} more lines)`;
    }
    
    return output;
  }

  getStats(): ChatStreamStats {
    return { ...this.stats };
  }

  resetStats(): void {
    this.stats = {
      turns: 0,
      toolExecutions: 0,
      errors: 0,
    };
  }
}

// Global instance
const claudeStreamer = new ClaudeStreamer();

// Exported function for backward compatibility
export async function chatStream(
  threadTs: string,
  userMessage: string,
  streamer: SlackStreamer,
  metadata?: { userId?: string }
): Promise<ToolExecution[]> {
  return claudeStreamer.chatStream(threadTs, userMessage, streamer, metadata);
}

// Export stats function
export function getChatStats(): ChatStreamStats {
  return claudeStreamer.getStats();
}

export function resetChatStats(): void {
  claudeStreamer.resetStats();
}