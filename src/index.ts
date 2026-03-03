import "dotenv/config";
import { App, LogLevel } from "@slack/bolt";
import { registerHandlers } from "./slack.js";

// Environment validation
const requiredEnvVars = {
  SLACK_BOT_TOKEN: process.env.SLACK_BOT_TOKEN,
  SLACK_APP_TOKEN: process.env.SLACK_APP_TOKEN,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
};

for (const [key, value] of Object.entries(requiredEnvVars)) {
  if (!value) {
    console.error(`❌ Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

// Configure logging level
const logLevel = (process.env.LOG_LEVEL as LogLevel) || LogLevel.INFO;

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  appToken: process.env.SLACK_APP_TOKEN,
  socketMode: true,
  logLevel,
});

// Graceful shutdown
const shutdown = async () => {
  console.log("🔄 Shutting down gracefully...");
  try {
    await app.stop();
    console.log("✅ Shutdown complete");
    process.exit(0);
  } catch (error) {
    console.error("❌ Error during shutdown:", error);
    process.exit(1);
  }
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// Handle unhandled errors
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught Exception:", error);
  process.exit(1);
});

async function start() {
  try {
    registerHandlers(app);
    
    await app.start();
    
    console.log("⚡ slack-code is running!");
    console.log(`   Model: ${process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514"}`);
    console.log(`   Default dir: ${process.env.DEFAULT_WORK_DIR || "~/dev"}`);
    console.log(`   Log level: ${logLevel}`);
    
    // Optional health check endpoint if port is specified
    if (process.env.PORT) {
      const port = parseInt(process.env.PORT, 10);
      console.log(`   Health check: http://localhost:${port}/health`);
    }
  } catch (error) {
    console.error("❌ Failed to start slack-code:", error);
    process.exit(1);
  }
}

start();