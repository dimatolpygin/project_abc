import { loadBotTokenConfig } from "../shared/config.js";

const env = loadBotTokenConfig();

const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/logOut`, {
  method: "POST"
});

const payload = await response.json();

if (!response.ok || payload.ok !== true) {
  throw new Error(`logOut failed: ${payload.description ?? response.statusText}`);
}

console.log("Official Bot API session closed successfully.");
