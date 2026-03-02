import type { App } from "@slack/bolt";
import { chat, type ClaudeResult } from "./claude.js";
import { setCwd, clearSession, getSession } from "./session.js";

const ALLOWED_USERS = process.env.ALLOWED_USERS
  ? process.env.ALLOWED_USERS.split(",").map((s) => s.trim())
  : [];

const SLACK_MSG_LIMIT = 3000;

function isAllowed(userId: string): boolean {
  if (ALLOWED_USERS.length === 0) return true;
  return ALLOWED_USERS.includes(userId);
}

function formatResult(result: ClaudeResult): string[] {
  const messages: string[] = [];
  let text = result.text || "";

  // If there were tool executions, add a summary
  if (result.toolExecutions.length > 0) {
    const toolSummary = result.toolExecutions
      .map((t) => {
        const cmd =
          t.tool === "bash"
            ? t.input.command
            : `${t.tool}(${t.input.path || ""})`;
        return `\`${cmd}\``;
      })
      .join(" → ");

    if (text) {
      text = `${text}\n\n_Tools: ${toolSummary}_`;
    } else {
      text = `_Tools: ${toolSummary}_`;
    }
  }

  if (!text) text = "_(no response)_";

  // Split long messages
  if (text.length <= SLACK_MSG_LIMIT) {
    messages.push(text);
  } else {
    // Try to split at newlines
    let remaining = text;
    while (remaining.length > 0) {
      if (remaining.length <= SLACK_MSG_LIMIT) {
        messages.push(remaining);
        break;
      }
      let splitAt = remaining.lastIndexOf("\n", SLACK_MSG_LIMIT);
      if (splitAt < SLACK_MSG_LIMIT / 2) splitAt = SLACK_MSG_LIMIT;
      messages.push(remaining.slice(0, splitAt));
      remaining = remaining.slice(splitAt);
    }
  }

  return messages;
}

export function registerHandlers(app: App) {
  // Handle direct messages and app mentions
  app.event("message", async ({ event, say }) => {
    // Skip bot messages, message_changed, etc.
    if (!("text" in event) || !event.text) return;
    if ("bot_id" in event && event.bot_id) return;
    if ("subtype" in event && event.subtype) return;

    const userId = event.user;
    if (!userId || !isAllowed(userId)) return;

    // Only respond in DMs or threads where bot is mentioned
    const isDM = event.channel_type === "im";
    if (!isDM) return;

    const text = event.text.trim();
    const threadTs = ("thread_ts" in event && event.thread_ts) || event.ts;

    // Handle slash-like commands
    if (text.startsWith("/cd ")) {
      const newDir = text.slice(4).trim();
      const resolved = setCwd(threadTs, newDir);
      await say({ text: `📂 Working directory: \`${resolved}\``, thread_ts: threadTs });
      return;
    }

    if (text === "/clear") {
      clearSession(threadTs);
      await say({ text: "🧹 Session cleared.", thread_ts: threadTs });
      return;
    }

    if (text === "/cwd") {
      const session = getSession(threadTs);
      await say({ text: `📂 Current directory: \`${session.cwd}\``, thread_ts: threadTs });
      return;
    }

    // Add thinking reaction
    try {
      await app.client.reactions.add({
        channel: event.channel,
        timestamp: event.ts,
        name: "hourglass_flowing_sand",
      });
    } catch {}

    try {
      const result = await chat(threadTs, text);
      const messages = formatResult(result);

      for (const msg of messages) {
        await say({ text: msg, thread_ts: threadTs });
      }

      // Replace hourglass with checkmark
      try {
        await app.client.reactions.remove({
          channel: event.channel,
          timestamp: event.ts,
          name: "hourglass_flowing_sand",
        });
        await app.client.reactions.add({
          channel: event.channel,
          timestamp: event.ts,
          name: "white_check_mark",
        });
      } catch {}
    } catch (error: any) {
      console.error("Error:", error);
      await say({
        text: `❌ Error: ${error.message || "Unknown error"}`,
        thread_ts: threadTs,
      });
      try {
        await app.client.reactions.remove({
          channel: event.channel,
          timestamp: event.ts,
          name: "hourglass_flowing_sand",
        });
        await app.client.reactions.add({
          channel: event.channel,
          timestamp: event.ts,
          name: "x",
        });
      } catch {}
    }
  });

  // Handle app_mention in channels
  app.event("app_mention", async ({ event, say }) => {
    const userId = event.user;
    if (!isAllowed(userId)) return;

    const text = (event.text || "").replace(/<@[A-Z0-9]+>/g, "").trim();
    if (!text) return;

    const threadTs = event.thread_ts || event.ts;

    try {
      await app.client.reactions.add({
        channel: event.channel,
        timestamp: event.ts,
        name: "hourglass_flowing_sand",
      });
    } catch {}

    try {
      const result = await chat(threadTs, text);
      const messages = formatResult(result);

      for (const msg of messages) {
        await say({ text: msg, thread_ts: threadTs });
      }

      try {
        await app.client.reactions.remove({
          channel: event.channel,
          timestamp: event.ts,
          name: "hourglass_flowing_sand",
        });
        await app.client.reactions.add({
          channel: event.channel,
          timestamp: event.ts,
          name: "white_check_mark",
        });
      } catch {}
    } catch (error: any) {
      console.error("Error:", error);
      await say({
        text: `❌ Error: ${error.message || "Unknown error"}`,
        thread_ts: threadTs,
      });
    }
  });
}
