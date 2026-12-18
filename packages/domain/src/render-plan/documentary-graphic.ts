import { DomainError } from "../errors.js";

export const documentaryGraphicVersion = "documentary-graphic.remotion-4.0.548.v1" as const;
const families = {
  TIMELINE: [2,3], COMPARISON: [2,2], DIAGRAM: [2,4], MAP: [2,4], FIGURE: [1,1], QUOTE: [1,1],
} as const;

export interface DocumentaryGraphicItemV1 {
  readonly label: string;
  readonly detail: string;
  readonly position?: readonly [number, number];
}

export interface DocumentaryGraphicV1 {
  readonly schemaVersion: typeof documentaryGraphicVersion;
  readonly family: keyof typeof families;
  readonly title: string;
  readonly items: readonly DocumentaryGraphicItemV1[];
  readonly accent?: string;
}

function invalid(field: string): never {
  throw new DomainError("RENDER_PLAN_INVALID", "Invalid documentary graphic " + field + ".");
}

function exact(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      !required.every((key) => Object.hasOwn(value, key)) ||
      Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))) return invalid("properties");
  return value as Record<string, unknown>;
}

function text(value: unknown, limit: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > limit || value !== value.trim() ||
      /[\u0000-\u001f\u007f]/u.test(value)) return invalid("text");
  return value;
}

function point(value: unknown): readonly [number, number] {
  if (!Array.isArray(value) || value.length !== 2 ||
      ![value[0],value[1]].every((axis) => typeof axis === "number" && Number.isFinite(axis) && axis >= 0.1 && axis <= 0.9)) {
    return invalid("normalized map position");
  }
  return Object.freeze([value[0] as number, value[1] as number] as const);
}

export function normalizeDocumentaryGraphicV1(value: unknown): DocumentaryGraphicV1 {
  const raw = exact(value, ["schemaVersion","family","title","items"], ["accent"]);
  if (raw.schemaVersion !== documentaryGraphicVersion || typeof raw.family !== "string" ||
      !Object.hasOwn(families, raw.family)) return invalid("version or family");
  const family = raw.family as DocumentaryGraphicV1["family"];
  const [minimum, maximum] = families[family];
  if (!Array.isArray(raw.items) || raw.items.length < minimum || raw.items.length > maximum ||
      Object.keys(raw.items).length !== raw.items.length) return invalid("item count");
  if (Object.hasOwn(raw, "accent") && (typeof raw.accent !== "string" || !/^#[0-9a-f]{6}$/u.test(raw.accent))) return invalid("accent");
  const items = raw.items.map((entry: unknown) => {
    const item = exact(entry, family === "MAP" ? ["label","detail","position"] : ["label","detail"]);
    return Object.freeze({
      label: text(item.label, family === "TIMELINE" ? 16 : family === "MAP" || family === "DIAGRAM" ? 22 : 36),
      detail: text(item.detail, family === "QUOTE" ? 140 : family === "MAP" ? 36 : family === "DIAGRAM" ? 48 : 74),
      ...(family === "MAP" ? { position: point(item.position) } : {}),
    });
  });
  return Object.freeze({
    schemaVersion: documentaryGraphicVersion,
    family,
    title: text(raw.title, 64),
    items: Object.freeze(items),
    ...(typeof raw.accent === "string" ? { accent: raw.accent } : {}),
  });
}
