import { readFile } from "node:fs/promises";

const API = "https://discord.com/api/v10";
const SUPPRESS_NOTIFICATIONS = 1 << 12;
const IS_COMPONENTS_V2 = 1 << 15;
const BUMP_LIFETIME = 5000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function imageName(message) {
  const container = message.components?.find((part) => part.type === 17);
  const gallery = container?.components.find((part) => part.type === 12);
  const url = gallery?.items[0]?.media?.url ?? message.embeds?.[0]?.image?.url;
  if (!url) return null;
  if (url.startsWith("attachment://")) return url.slice("attachment://".length);
  return new URL(url).pathname.split("/").pop();
}

export function connect(token) {
  async function request(method, path, body) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const isForm = body instanceof FormData;
      const res = await fetch(API + path, {
        method,
        headers: {
          Authorization: `Bot ${token}`,
          ...(body && !isForm ? { "Content-Type": "application/json" } : {}),
        },
        body: !body ? undefined : isForm ? body : JSON.stringify(body),
      });

      if (res.status === 429) {
        const { retry_after } = await res.json();
        await sleep(retry_after * 1000 + 250);
        continue;
      }
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      return res.status === 204 ? null : res.json();
    }
    throw new Error(`${method} ${path}: still rate limited after retries`);
  }

  function form(payload, png, filename) {
    const data = new FormData();
    data.append(
      "payload_json",
      JSON.stringify({ ...payload, attachments: [{ id: 0, filename }] }),
    );
    data.append("files[0]", new Blob([png], { type: "image/png" }), filename);
    return data;
  }

  async function locate(channelId, filename) {
    const me = await request("GET", "/users/@me");
    const recent = await request("GET", `/channels/${channelId}/messages?limit=50`);
    return recent.find(
      (message) =>
        message.author.id === me.id &&
        imageName(message) === filename,
    );
  }

  async function remove({ channelId, filename }) {
    const existing = await locate(channelId, filename);
    if (!existing) return false;
    await request("DELETE", `/channels/${channelId}/messages/${existing.id}`);
    return true;
  }

  async function publish({ channelId, container, png, filename, repost = false }) {
    const existing = await locate(channelId, filename);
    const payload = {
      flags: IS_COMPONENTS_V2,
      components: [container],
      allowed_mentions: { parse: [] },
    };

    if (existing && !repost) {
      if (!(existing.flags & IS_COMPONENTS_V2)) {
        payload.content = null;
        payload.embeds = [];
      }
      await request(
        "PATCH",
        `/channels/${channelId}/messages/${existing.id}`,
        form(payload, png, filename),
      );
      return { action: "edited", id: existing.id };
    }

    const created = await request(
      "POST",
      `/channels/${channelId}/messages`,
      form({ ...payload, flags: IS_COMPONENTS_V2 | SUPPRESS_NOTIFICATIONS }, png, filename),
    );
    if (existing) {
      await request("DELETE", `/channels/${channelId}/messages/${existing.id}`).catch((error) =>
        console.error(`${channelId}: could not delete previous card ${existing.id}: ${error.message}`),
      );
      return { action: "reposted", id: created.id };
    }
    return { action: "posted", id: created.id };
  }

  async function flash({ channelId, content }) {
    const sent = await request("POST", `/channels/${channelId}/messages`, {
      content,
      flags: SUPPRESS_NOTIFICATIONS,
      allowed_mentions: { parse: [] },
    });
    setTimeout(() => {
      request("DELETE", `/channels/${channelId}/messages/${sent.id}`).catch((error) =>
        console.error(`${channelId}: could not delete bump ${sent.id}: ${error.message}`),
      );
    }, BUMP_LIFETIME);
    return sent;
  }

  async function guildProfile(id) {
    const { name, icon } = await request("GET", `/guilds/${id}`);
    if (!icon) return { name };
    const bytes = await fetch(`https://cdn.discordapp.com/icons/${id}/${icon}.png?size=128`, {
      signal: AbortSignal.timeout(5000),
    }).then(res => res.ok ? res.arrayBuffer() : null).catch(() => null);
    return { name, icon: bytes && Buffer.from(bytes) };
  }

  async function resolveEmoji() {
    const path = `/applications/${process.env.DISCORD_APP_ID}/emojis`;
    const { items } = await request("GET", path);
    const name = "prothesmia";
    let emoji = items.find(item => item.name === name);
    if (!emoji) {
      const image = await readFile(new URL("../avatar.png", import.meta.url), "base64");
      emoji = await request("POST", path, { name, image: `data:image/png;base64,${image}` });
    }
    return `<:${name}:${emoji.id}>`;
  }

  let emoji;
  const footerEmoji = () => emoji ??= resolveEmoji().catch(error => {
    console.error(`footer emoji: ${error.message}`);
    return "";
  });

  return { publish, remove, flash, guildProfile, footerEmoji };
}
