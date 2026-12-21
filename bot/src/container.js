import { createHash } from "node:crypto";

export function cardName(label) {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  const hash = createHash("sha1").update(label).digest("hex").slice(0, 6);
  return `${slug || "card"}-${hash}.png`;
}

export function buildContainer(countdown, now, emoji = "") {
  const gallery = {
    type: 12,
    items: [{
      media: { url: `attachment://${cardName(countdown.label)}` },
      description: `${countdown.tag ?? countdown.label} countdown`.trim().slice(0, 1024),
    }],
  };
  const footer = {
    type: 10,
    content: `-# ${emoji ? `${emoji} ` : ""}<t:${Math.floor(now.getTime() / 1000)}:t>  |  [prothesmia.xyz](https://prothesmia.xyz)`,
  };
  const detail = countdown.thumbnail ? {
    type: 9,
    components: [footer],
    accessory: { type: 11, media: { url: countdown.thumbnail } },
  } : footer;
  return { type: 17, components: [gallery, detail] };
}
