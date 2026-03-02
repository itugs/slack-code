import Anthropic from "@anthropic-ai/sdk";
import { toolDefinitions, executeTool } from "./tools.js";
import { getSession } from "./session.js";
import type { SlackStreamer } from "./stream.js";

const client = new Anthropic();
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514";
const MAX_TURNS = 20;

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

/**
 * Stream a conversation turn. Text deltas are pushed to the SlackStreamer
 * in real time. Tool calls are executed between streaming rounds.
 */
export async function chatStream(
  threadTs: string,
  userMessage: string,
  streamer: SlackStreamer
): Promise<ToolExecution[]> {
  const session = getSession(threadTs);
  const toolExecutions: ToolExecution[] = [];

  session.messages.push({
    role: "user",
    content: `[cwd: ${session.cwd}]\n${userMessage}`,
  });

  if (session.messages.length > 40) {
    session.messages = session.messages.slice(-40);
  }

  let turns = 0;

  while (turns < MAX_TURNS) {
    turns++;

    const stream = client.messages.stream({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      tools: toolDefinitions,
      messages: session.messages,
    });

    // Use the built-in 'text' event for streaming deltas
    stream.on("text", async (textDelta: string) => {
      await streamer.append(textDelta);
    });

    const finalMessage = await stream.finalMessage();

    // Save to history
    session.messages.push({
      role: "assistant",
      content: finalMessage.content as Anthropic.ContentBlockParam[],
    });

    // Execute tools if any
    const toolResults: Anthropic.ToolResultBlockParam[] = [];

    for (const block of finalMessage.content) {
      if (block.type === "tool_use") {
        const input = block.input as Record<string, string>;
        const toolLabel =
          block.name === "bash"
            ? input.command
            : `${block.name}(${input.path || ""})`;

        await streamer.postStatus(`🔧 \`${toolLabel}\``);

        const output = await executeTool(block.name, input, session.cwd);

        toolExecutions.push({ tool: block.name, input, output });

        // Stream a snippet of the tool output
        const preview =
          output.length > 500
            ? output.slice(0, 500) + "\n... (truncated)"
            : output;
        await streamer.append(`\n\`\`\`\n${preview}\n\`\`\`\n`);

        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: output.slice(0, 50_000),
        });
      }
    }

    if (
      finalMessage.stop_reason === "end_turn" ||
      toolResults.length === 0
    ) {
      return toolExecutions;
    }

    // Continue with tool results
    session.messages.push({ role: "user", content: toolResults });
  }

  await streamer.append(
    "\n⚠️ Max tool turns reached. Send a follow-up to continue."
  );
  return toolExecutions;
}
