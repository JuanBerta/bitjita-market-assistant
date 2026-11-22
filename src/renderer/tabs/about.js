// About: credits of the original application and where to send feedback.

import { h, toast } from "../ui.js";

const PROFILE_URL = "https://bitjita.com/players/1369094290262440373/overview";
const DISCORD_USER = "kamarasa_";

export function createAboutTab() {
  const link = h(
    "a",
    {
      href: PROFILE_URL,
      onclick: (event) => {
        event.preventDefault();
        window.api.openExternal(PROFILE_URL).catch(() => {});
      },
    },
    "Aron",
  );

  async function copyDiscord() {
    try {
      await navigator.clipboard.writeText(DISCORD_USER);
      toast("Discord username copied");
    } catch {
      toast("Select the name and press Ctrl+C");
    }
  }

  const el = h(
    "div.about",
    h("h2", "About BitJita Market Assistant"),
    h("p", "Hi, I’m ", link, "."),
    h("p", "I developed this application with the help of AI — to be fair, AI did most of the heavy lifting."),
    h(
      "p",
      "If you have any feedback, suggestions, or bug reports about the app, feel free to reach out to me on Discord.",
    ),
    h(
      "div",
      h("span.copy-chip", { title: "Click to copy", onclick: copyDiscord }, "Discord: ", h("span", DISCORD_USER)),
    ),
  );

  return { id: "about", title: "About", el };
}
