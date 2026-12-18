import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { cockpitPage } from "../src/modules/cockpit/cockpit.page.js";

class Element {
  public readonly children: Element[] = [];
  public readonly dataset = {};
  public readonly classList = { add() {} };
  public readonly attributes = new Map<string, string>();
  public textContent = "";
  public href = "";
  public src = "";
  public constructor(public readonly name: string) {}
  public append(...children: Element[]) { this.children.push(...children); }
  public setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  public addEventListener() {}
  public descendants(): Element[] { return this.children.flatMap(child => [child, ...child.descendants()]); }
}

const story = { id: "story-1", title: "Apollo 11 — L’alarme 1202", channelProfileId: "profile-1", status: "READY_FOR_REVIEW" };
const media = { provenance: "LOCAL_PREVIEW_IMPORTED", assets: ["voice-kokoro", "voice-pocket", "voice-supertonic", "voice-1-00", "voice-1-32"],
  launch: { storyId: story.id, channelProfileId: story.channelProfileId } };

function render(item: typeof story | null, reference: typeof media | null = media, search = "", draftExists = true) {
  const content = new Element("main");
  const reads: string[] = [];
  const script = /<script>([\s\S]+)<\/script>/u.exec(cockpitPage(true).html)?.[1];
  assert.ok(script);
  assert.ok(script.endsWith("openSession();\n"));
  const functions = runInNewContext(script.replace(/openSession\(\);\n$/u, "({ launchPanel, voiceSamples, apolloPreview });"), {
    document: { querySelector: () => content, createElement: (name: string) => new Element(name) },
    location: { pathname: "/admin/cockpit", search },
    URLSearchParams,
    fetch: async (path: string, request: { method?: string; body?: string }) => {
      assert.equal(request.method ?? "GET", "GET");
      assert.equal(request.body, undefined);
      reads.push(path);
      const draftPath = path.endsWith("/channels/drafts/profile-1");
      const data = path.includes("reference-media") ? reference : draftPath
        ? (draftExists ? { channelProfileId: story.channelProfileId } : null) : item;
      return { ok: data !== null, status: 404, json: async () => data };
    },
  }) as { launchPanel(): Promise<Element | null>; voiceSamples(index: typeof media): Element; apolloPreview(): Promise<void> };
  return { ...functions, reads, content };
}

test("the launch dashboard links to the existing protected decision screens using the exact story and channel", async () => {
  const ui = render(story);
  const panel = await ui.launchPanel();
  assert.ok(panel);
  const origin = "/admin/cockpit?vue=";
  assert.deepEqual(panel.descendants().filter(item => item.name === "a").map(item => item.href), [
    origin + "videos&detail=story-1#approbation-sujet",
    origin + "videos&apercu=apollo-11&onglet=voix",
    origin + "videos&detail=story-1&revue=1",
    origin + "channels&brouillon=profile-1&etape=1",
    origin + "channels&brouillon=profile-1#chain-connection",
    origin + "channels&brouillon=profile-1#chain-private-test",
    origin + "channels&brouillon=profile-1#chain-activation",
    origin + "videos&detail=story-1&revue=1#production-authorization",
  ]);
  const absent = render(story, null);
  assert.equal(await absent.launchPanel(), null);
  assert.equal(absent.reads.length, 1);
  assert.equal(await render({ ...story, id: "duplicate-story" }).launchPanel(), null);
  assert.equal(await render({ ...story, channelProfileId: "another-profile" }).launchPanel(), null);
  assert.equal(await render(story, media, "", false).launchPanel(), null);
});

test("the voice comparison retains the existing audio and documents the tested weights and fees", () => {
  const nodes = render(story).voiceSamples(media).descendants();
  assert.equal(nodes.filter(item => item.name === "audio").length, 5);
  const body = nodes.map(item => item.textContent).join(" ");
  for (const expected of ["qualification interne", "CC BY 4.0", "OpenRAIL-M", "Apache 2.0", "0 USD", "26,9 s", "22,1 s", "192,0 s"]) {
    assert.ok(body.includes(expected), expected);
  }
  assert.equal(nodes.filter(item => item.name === "a" && item.href.startsWith("https://")).length, 3);
});

test("the voice shortcut opens the protected preview directly on the Voice tab", async () => {
  const ui = render(story, { ...media, assets: ["film", ...media.assets] }, "?apercu=apollo-11&onglet=voix");
  await ui.apolloPreview();
  const activeTab = ui.content.descendants().find(item => item.attributes.get("role") === "tab"
    && item.attributes.get("aria-selected") === "true");
  assert.equal(activeTab?.textContent, "Voix");
});
