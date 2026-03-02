import "dotenv/config";
import { App } from "@slack/bolt";
import { registerHandlers } from "./slack.js";

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  appToken: process.env.SLACK_APP_TOKEN,
  socketMode: true,
});

registerHandlers(app as any);

(async () => {
  await app.start();
  console.log("⚡ slack-code is running!");
  console.log(`   Model: ${process.env.CLAUDE_MODEL || "claude-sonnet-4-20250514"}`);
  console.log(`   Default dir: ${process.env.DEFAULT_WORK_DIR || "~/dev"}`);
})();
