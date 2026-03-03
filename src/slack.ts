import type { App } from "@slack/bolt";
import { chatStream } from "./claude.js";
import { setCwd, clearSession, getSession, getSessionStats } from "./session.js";
import { SlackStreamer } from "./stream.js";

// Configuration
const ALLOWED_USERS = process.env.ALLOWED_USERS
  ? process.env.ALLOWED_USERS.split(",").map((s) => s.trim())
  : [];

const ENABLE_DM_ONLY = process.env.ENABLE_DM_ONLY !== "false"; // Default to true
const COMMAND_PREFIX = process.env.COMMAND_PREFIX || "/";

// User access control
function isAllowed(userId: string): boolean {
  if (ALLOWED_USERS.length === 0) {
    console.warn("⚠️ No ALLOWED_USERS configured - allowing all users");
    return true;
  }
  
  const allowed = ALLOWED_USERS.includes(userId);
  if (!allowed) {
    console.warn(`🚫 Access denied for user ${userId}`);
  }
  return allowed;
}

// Message handler with improved error handling and logging
async function handleMessage(
  app: App,
  channel: string,
  userTs: string,
  threadTs: string,
  text: string,
  userId?: string
): Promise<void> {
  const trimmedText = text.trim();
  
  if (!trimmedText) {
    console.log("📝 Ignoring empty message");
    return;
  }

  console.log(`📨 Handling message from ${userId || 'unknown'} in ${channel}: ${trimmedText.slice(0, 100)}${trimmedText.length > 100 ? '...' : ''}`);

  try {
    // Handle slash-like commands
    if (trimmedText.startsWith(`${COMMAND_PREFIX}cd `)) {
      await handleCdCommand(app, channel, threadTs, trimmedText);
      return;
    }

    if (trimmedText === `${COMMAND_PREFIX}clear`) {
      await handleClearCommand(app, channel, threadTs);
      return;
    }

    if (trimmedText === `${COMMAND_PREFIX}cwd`) {
      await handleCwdCommand(app, channel, threadTs);
      return;
    }

    if (trimmedText === `${COMMAND_PREFIX}stats`) {
      await handleStatsCommand(app, channel, threadTs);
      return;
    }

    if (trimmedText === `${COMMAND_PREFIX}help`) {
      await handleHelpCommand(app, channel, threadTs);
      return;
    }

    // Handle Claude conversation
    await handleClaudeMessage(app, channel, userTs, threadTs, trimmedText, userId);

  } catch (error) {
    console.error("❌ Error in handleMessage:", error);
    await sendErrorMessage(app, channel, threadTs, error);
  }
}

async function handleCdCommand(app: App, channel: string, threadTs: string, text: string): Promise<void> {
  try {
    const newDir = text.slice(4).trim();
    if (!newDir) {
      await app.client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text: "❌ Usage: `/cd <directory>`",
      });
      return;
    }

    const resolved = setCwd(threadTs, newDir);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: `📂 Working directory: \`${resolved}\``,
    });
    
    console.log(`📂 Changed directory for ${threadTs}: ${resolved}`);
  } catch (error) {
    console.error("❌ Error in cd command:", error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: `❌ Failed to change directory: ${errorMessage}`,
    });
  }
}

async function handleClearCommand(app: App, channel: string, threadTs: string): Promise<void> {
  try {
    const cleared = clearSession(threadTs);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: cleared ? "🧹 Session cleared." : "⚠️ No session to clear.",
    });
    
    console.log(`🧹 Session cleared for ${threadTs}`);
  } catch (error) {
    console.error("❌ Error in clear command:", error);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: "❌ Failed to clear session",
    });
  }
}

async function handleCwdCommand(app: App, channel: string, threadTs: string): Promise<void> {
  try {
    const session = getSession(threadTs);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: `📂 Current directory: \`${session.cwd}\``,
    });
  } catch (error) {
    console.error("❌ Error in cwd command:", error);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: "❌ Failed to get current directory",
    });
  }
}

async function handleStatsCommand(app: App, channel: string, threadTs: string): Promise<void> {
  try {
    const stats = getSessionStats();
    const uptime = process.uptime();
    const uptimeHours = Math.floor(uptime / 3600);
    const uptimeMinutes = Math.floor((uptime % 3600) / 60);
    
    const statsText = [
      `📊 *Slack-Code Stats*`,
      `• Active sessions: ${stats.activeSessions}`,
      `• Total sessions: ${stats.totalSessions}`,
      `• Uptime: ${uptimeHours}h ${uptimeMinutes}m`,
      `• Memory: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`,
    ].join('\n');

    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: statsText,
    });
  } catch (error) {
    console.error("❌ Error in stats command:", error);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: "❌ Failed to get stats",
    });
  }
}

async function handleHelpCommand(app: App, channel: string, threadTs: string): Promise<void> {
  try {
    const helpText = [
      `🤖 *Slack-Code Help*`,
      ``,
      `*Commands:*`,
      `• \`${COMMAND_PREFIX}cd <dir>\` - Change working directory`,
      `• \`${COMMAND_PREFIX}cwd\` - Show current directory`,
      `• \`${COMMAND_PREFIX}clear\` - Clear conversation history`,
      `• \`${COMMAND_PREFIX}stats\` - Show system stats`,
      `• \`${COMMAND_PREFIX}help\` - Show this help`,
      ``,
      `*Usage:*`,
      `Just chat normally! I can read/write files, run commands, and help with coding.`,
      ``,
      `*Model:* \`${process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514"}\``,
    ].join('\n');

    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: helpText,
    });
  } catch (error) {
    console.error("❌ Error in help command:", error);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: "❌ Failed to show help",
    });
  }
}

async function handleClaudeMessage(
  app: App,
  channel: string,
  userTs: string,
  threadTs: string,
  text: string,
  userId?: string
): Promise<void> {
  let thinkingReactionAdded = false;
  
  try {
    // Add thinking reaction
    try {
      await app.client.reactions.add({
        channel,
        timestamp: userTs,
        name: "hourglass_flowing_sand",
      });
      thinkingReactionAdded = true;
    } catch (reactionError) {
      console.warn("⚠️ Failed to add thinking reaction:", reactionError);
    }

    const streamer = new SlackStreamer(app.client, channel, threadTs);

    try {
      const toolExecutions = await chatStream(threadTs, text, streamer, { userId });
      await streamer.finalize();

      // Log tool execution summary
      if (toolExecutions.length > 0) {
        const successful = toolExecutions.filter(t => t.success).length;
        const failed = toolExecutions.length - successful;
        console.log(`🔧 Tool executions: ${successful} successful, ${failed} failed`);
      }

      // Add success reaction
      try {
        if (thinkingReactionAdded) {
          await app.client.reactions.remove({
            channel,
            timestamp: userTs,
            name: "hourglass_flowing_sand",
          });
        }
        await app.client.reactions.add({
          channel,
          timestamp: userTs,
          name: "white_check_mark",
        });
      } catch (reactionError) {
        console.warn("⚠️ Failed to update success reaction:", reactionError);
      }

      console.log(`✅ Message handled successfully for ${threadTs}`);

    } catch (error) {
      console.error("❌ Error in Claude conversation:", error);
      await streamer.finalize();
      
      const errorMessage = error instanceof Error ? error.message : String(error);
      await app.client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text: `❌ Error: ${errorMessage}`,
      });

      // Add error reaction
      try {
        if (thinkingReactionAdded) {
          await app.client.reactions.remove({
            channel,
            timestamp: userTs,
            name: "hourglass_flowing_sand",
          });
        }
        await app.client.reactions.add({
          channel,
          timestamp: userTs,
          name: "x",
        });
      } catch (reactionError) {
        console.warn("⚠️ Failed to add error reaction:", reactionError);
      }
    }
  } catch (error) {
    console.error("❌ Critical error in handleClaudeMessage:", error);
    await sendErrorMessage(app, channel, threadTs, error);
  }
}

async function sendErrorMessage(app: App, channel: string, threadTs: string, error: unknown): Promise<void> {
  try {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: `❌ An unexpected error occurred: ${errorMessage}`,
    });
  } catch (postError) {
    console.error("❌ Failed to send error message:", postError);
  }
}

// Event handlers registration
export function registerHandlers(app: App): void {
  if (!app) {
    throw new Error("Slack app instance is required");
  }

  console.log("🔌 Registering Slack event handlers...");

  // Direct message handler
  app.event("message", async ({ event, client }) => {
    try {
      // Type guards and validation
      if (!("text" in event) || !event.text) return;
      if ("bot_id" in event && event.bot_id) return;
      if ("subtype" in event && event.subtype) return;

      const userId = event.user;
      if (!userId) {
        console.warn("⚠️ Message without user ID");
        return;
      }

      if (!isAllowed(userId)) return;

      // Check if it's a DM when DM_ONLY mode is enabled
      if (ENABLE_DM_ONLY) {
        const isDM = event.channel_type === "im";
        if (!isDM) {
          console.log(`📝 Ignoring non-DM message in channel ${event.channel}`);
          return;
        }
      }

      const text = event.text.trim();
      const threadTs = ("thread_ts" in event && event.thread_ts) || event.ts;

      await handleMessage(app, event.channel, event.ts, threadTs, text, userId);
      
    } catch (error) {
      console.error("❌ Error in message handler:", error);
    }
  });

  // App mention handler
  app.event("app_mention", async ({ event, client }) => {
    try {
      const userId = event.user;
      if (!userId) {
        console.warn("⚠️ App mention without user ID");
        return;
      }

      if (!isAllowed(userId)) return;

      // Remove bot mention from text
      const text = (event.text || "")
        .replace(/<@[A-Z0-9]+>/g, "")
        .trim();
        
      if (!text) {
        console.log("📝 Ignoring empty app mention");
        return;
      }

      const threadTs = event.thread_ts || event.ts;

      await handleMessage(app, event.channel, event.ts, threadTs, text, userId);
      
    } catch (error) {
      console.error("❌ Error in app mention handler:", error);
    }
  });

  // Error handler
  app.error(async (error) => {
    console.error("❌ Slack app error:", error);
  });

  console.log("✅ Slack event handlers registered");
  console.log(`🔧 Configuration: DM_ONLY=${ENABLE_DM_ONLY}, COMMAND_PREFIX=${COMMAND_PREFIX}`);
  console.log(`👥 Allowed users: ${ALLOWED_USERS.length === 0 ? 'ALL' : ALLOWED_USERS.join(', ')}`);
}