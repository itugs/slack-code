import Anthropic from "@anthropic-ai/sdk";
import { toolDefinitions, executeTool } from "./tools.js";
import { getSession } from "./session.js";

const client = new Anthropic();
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514";
const MAX_TURNS = 20; // prevent infinite tool loops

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
}

export interface ClaudeResult {
  text: string;
  toolExecutions: ToolExecution[];
}

export async function chat(
  threadTs: string,
  userMessage: string
): Promise<ClaudeResult> {
  const session = getSession(threadTs);
  const toolExecutions: ToolExecution[] = [];

  session.messages.push({
    role: "user",
    content: `[cwd: ${session.cwd}]\n${userMessage}`,
  });

  // Trim history to last 40 messages to stay within context
  if (session.messages.length > 40) {
    session.messages = session.messages.slice(-40);
  }

  let turns = 0;

  while (turns < MAX_TURNS) {
    turns++;

    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      tools: toolDefinitions,
      messages: session.messages,
    });

    // Collect text and tool use blocks
    const textParts: string[] = [];
    const toolUseBlocks: Anthropic.ContentBlockParam[] = [];
    const toolResults: Anthropic.ToolResultBlockParam[] = [];

    for (const block of response.content) {
      if (block.type === "text") {
        textParts.push(block.text);
      } else if (block.type === "tool_use") {
        toolUseBlocks.push(block);

        const output = await executeTool(
          block.name,
          block.input as Record<string, string>,
          session.cwd
        );
        toolExecutions.push({
          tool: block.name,
          input: block.input as Record<string, string>,
          output,
        });
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: output.slice(0, 50_000), // cap tool output
        });
      }
    }

    // Add assistant response to history
    session.messages.push({
      role: "assistant",
      content: response.content as Anthropic.ContentBlockParam[],
    });

    // If no tool use, we're done
    if (response.stop_reason === "end_turn" || toolResults.length === 0) {
      return { text: textParts.join("\n"), toolExecutions };
    }

    // Add tool results and continue
    session.messages.push({
      role: "user",
      content: toolResults,
    });
  }

  return {
    text: "⚠️ Max tool execution turns reached. Please continue with a follow-up message.",
    toolExecutions,
  };
}
