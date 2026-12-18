import assert from "node:assert/strict";
import test from "node:test";

import { documentaryGraphicVersion, normalizeDocumentaryGraphicV1, normalizeRenderPlanStoryboardSceneV1 } from "../src/index.js";

const items = [{ label: "1969", detail: "Descente d’Apollo 11" }, { label: "1202", detail: "Travail prioritaire" }];

test("validates the six documentary graphic families as bounded data", () => {
  for (const family of ["TIMELINE", "COMPARISON", "DIAGRAM"] as const) {
    const graphic = { schemaVersion: documentaryGraphicVersion, family, title: "Première phase", items };
    assert.deepEqual(normalizeDocumentaryGraphicV1(graphic), graphic);
  }
  for (const family of ["FIGURE", "QUOTE"] as const) {
    const graphic = { schemaVersion: documentaryGraphicVersion, family, title: "L’alarme", items: [items[0]] };
    assert.deepEqual(normalizeDocumentaryGraphicV1(graphic), graphic);
  }
  const map = { schemaVersion: documentaryGraphicVersion, family: "MAP", title: "Deux points",
    items: [{ ...items[0]!, position: [0.2, 0.3] }, { ...items[1]!, position: [0.7, 0.8] }] };
  assert.deepEqual(normalizeDocumentaryGraphicV1(map), map);
  assert.throws(() => normalizeDocumentaryGraphicV1({ ...map, items: [{ ...items[0]!, position: [0.5, 1.1] }, map.items[1]] }), /map position/u);
  assert.throws(() => normalizeDocumentaryGraphicV1({ ...map, items: [{ ...items[0]!, position: new Array(2) }, map.items[1]] }), /map position/u);
  assert.throws(() => normalizeDocumentaryGraphicV1({ ...map, accent: "url(https://example.invalid)" }), /accent/u);
});

test("retains graphic data on the same approved storyboard scene", () => {
  const graphic = { schemaVersion: documentaryGraphicVersion, family: "TIMELINE", title: "Une alarme", items };
  const scene = { layout: "SUCCESSIVE_SHOTS", manufactureDisclaimer: null, graphic,
    shots: [{ usageSlot: "primary", durationMs: 1000, cropNormalizedXYWH: [0,0,1,1], scaleLabel: null, attribution: "Archive" }] };
  assert.deepEqual(normalizeRenderPlanStoryboardSceneV1(scene), scene);
  const { graphic: _graphic, ...legacy } = scene;
  assert.deepEqual(normalizeRenderPlanStoryboardSceneV1(legacy), legacy);
});

test("accepts the optional photo transition only between successive shots", () => {
  const shot = { usageSlot: "primary", durationMs: 500, cropNormalizedXYWH: [0,0,1,1], scaleLabel: null, attribution: "Archive" };
  const scene = { layout: "SUCCESSIVE_SHOTS", manufactureDisclaimer: null, photoTransition: "FADE_THROUGH_BLACK",
    shots: [shot, { ...shot, usageSlot: "shot-2" }] };
  assert.deepEqual(normalizeRenderPlanStoryboardSceneV1(scene), scene);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1({ ...scene, layout: "PANELS_SIMULTANEOUS" }), /photo transition/u);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1({ ...scene, shots: [shot] }), /photo transition/u);
});

test("retains an exact timed archive interval only on a successive shot", () => {
  const shot = { usageSlot: "primary", durationMs: 1000, cropNormalizedXYWH: [0,0,1,1], scaleLabel: null, attribution: "Archive credit",
    videoInterval: { startMs: 400, endMs: 1400 } };
  const scene = { layout: "SUCCESSIVE_SHOTS", manufactureDisclaimer: null, shots: [shot] };
  assert.deepEqual(normalizeRenderPlanStoryboardSceneV1(scene), scene);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1({ ...scene, shots: [{ ...shot, durationMs: 900 }] }), /interval/iu);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1({ ...scene, shots: [{ ...shot, videoInterval: { startMs: -1, endMs: 999 } }] }), /interval/iu);
  const second = { ...shot, usageSlot: "shot-2" };
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1({ ...scene, layout: "PANELS_SIMULTANEOUS", shots: [shot, second] }), /archive/iu);
  assert.throws(() => normalizeRenderPlanStoryboardSceneV1({ ...scene, photoTransition: "FADE_THROUGH_BLACK", shots: [shot, second] }), /archive/iu);
});
