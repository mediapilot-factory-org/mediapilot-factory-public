/// <reference lib="dom" />

import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { AbsoluteFill, Composition, interpolate, registerRoot, useCurrentFrame, useVideoConfig } from "remotion";
import type { DocumentaryGraphicV1 } from "@mediapilot/domain";

type GraphicProps = { graphic: DocumentaryGraphicV1; frameCount: number };
type GraphicItem = DocumentaryGraphicV1["items"][number];

const base = "#111926";
const surface = "#1d2b3c";
const muted = "#bdcbd8";
const border = "#33475d";
const contentPadding = { top: 26, horizontal: 34, bottom: 43 };

function Card({ item, accent, emphasis = false, compact = false }: { item: GraphicItem; accent: string; emphasis?: boolean; compact?: boolean }) {
  return <div style={{ minWidth: 0, background: surface, border: "1px solid " + border, padding: compact ? "9px 14px" : "18px 20px", borderRadius: 8 }}>
    <div style={{ color: accent, fontSize: emphasis ? 36 : compact ? 19 : 24, fontWeight: 700, overflowWrap: "anywhere" }}>{item.label}</div>
    <div style={{ marginTop: 6, color: muted, fontSize: compact ? 17 : 22, lineHeight: 1.15, overflowWrap: "anywhere" }}>{item.detail}</div>
  </div>;
}

function GraphicLayout({ graphic, accent }: { graphic: DocumentaryGraphicV1; accent: string }) {
  const { family, items } = graphic;
  switch (family) {
    case "TIMELINE":
      return <div style={{ display: "grid", gap: 12, marginTop: 6 }}>
        {items.map((item, index) => <div key={index} style={{ display: "grid", gridTemplateColumns: "120px 1fr", alignItems: "center", minHeight: 62, paddingLeft: 18, borderLeft: "3px solid " + accent, background: surface }}>
          <div style={{ color: accent, fontWeight: 700, fontSize: 23, overflowWrap: "anywhere" }}>{item.label}</div>
          <div style={{ color: muted, padding: "7px 12px", fontSize: 22, overflowWrap: "anywhere" }}>{item.detail}</div>
        </div>)}
      </div>;
    case "COMPARISON":
      return <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginTop: 18 }}>
        {items.map((item, index) => <Card key={index} item={item} accent={accent} emphasis />)}
      </div>;
    case "DIAGRAM":
      return <div style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr", marginTop: 10 }}>
        {items.map((item, index) => <Card key={index} item={{ ...item, label: String(index + 1).padStart(2, "0") + " " + item.label }} accent={accent} compact />)}
      </div>;
    case "MAP":
      return <div style={{ display: "grid", gridTemplateColumns: "1fr 200px", gap: 16, minHeight: 214 }}>
        <div style={{ position: "relative", backgroundColor: surface, border: "1px solid " + border, borderRadius: 8,
          backgroundImage: "linear-gradient(#33475d 1px, transparent 1px), linear-gradient(90deg, #33475d 1px, transparent 1px)", backgroundSize: "32px 32px" }}>
          {items.map((item, index) => <div key={index} style={{ position: "absolute", left: String(item.position![0] * 100) + "%", top: String(item.position![1] * 100) + "%",
            translate: "-50% -50%", color: base, background: accent, borderRadius: "100%", width: 31, height: 31, display: "grid", placeItems: "center", fontSize: 18, fontWeight: 700 }}>{index + 1}</div>)}
        </div>
        <div style={{ display: "grid", alignContent: "center", gap: 8 }}>
          {items.map((item, index) => <div key={index} style={{ fontSize: 17, lineHeight: 1.1 }}>
            <strong style={{ color: accent }}>{index + 1} · {item.label}</strong><br /><span style={{ color: muted }}>{item.detail}</span>
          </div>)}
        </div>
      </div>;
    case "FIGURE":
      return <div style={{ marginTop: 12, background: surface, padding: "12px 26px", borderLeft: "4px solid " + accent }}>
        <div style={{ fontSize: items[0]!.label.length > 12 ? 40 : 72, fontWeight: 700, color: accent, overflowWrap: "anywhere" }}>{items[0]!.label}</div>
        <div style={{ fontSize: 25, color: muted }}>{items[0]!.detail}</div>
      </div>;
    case "QUOTE":
      return <div style={{ marginTop: 10, background: surface, borderLeft: "4px solid " + accent, padding: "12px 26px" }}>
        <div style={{ fontSize: 26, lineHeight: 1.12, overflowWrap: "anywhere" }}>« {items[0]!.detail} »</div>
        <div style={{ marginTop: 14, fontSize: 21, color: accent }}>{items[0]!.label}</div>
      </div>;
  }
}

function DocumentaryGraphic({ graphic }: GraphicProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;

    content.style.zoom = "1";
    const height = viewport.getBoundingClientRect().height;
    if (content.getBoundingClientRect().height <= height) return;
    let lower = 0;
    let upper = 1;
    for (let pass = 0; pass < 7; pass += 1) {
      const scale = (lower + upper) / 2;
      content.style.zoom = String(scale);
      if (content.getBoundingClientRect().height <= height) lower = scale;
      else upper = scale;
    }
    content.style.zoom = String(lower);
  }, [graphic]);
  const frame = useCurrentFrame();
  const { durationInFrames, width, height } = useVideoConfig();
  const progress = durationInFrames === 1 ? 1 : frame / (durationInFrames - 1);
  const reveal = interpolate(progress, [0, 0.3], [0, 1], { extrapolateRight: "clamp" });
  const accent = graphic.accent ?? "#f5c46b";
  const opening: CSSProperties = { opacity: reveal, transform: "translateY(" + (1 - reveal) * 14 + "px)" };
  return <AbsoluteFill style={{ boxSizing: "border-box", backgroundColor: base, color: "#f6f7fa", overflow: "hidden", fontFamily: "DejaVu Sans, Arial, sans-serif" }}>
    <div ref={viewportRef} style={{ position: "absolute", top: contentPadding.top, left: contentPadding.horizontal,
      width: width - 2 * contentPadding.horizontal, height: height - contentPadding.top - contentPadding.bottom }}>
      <div ref={contentRef} style={{ overflowWrap: "anywhere" }}>
        <div style={{ ...opening, fontSize: 32, fontWeight: 700, lineHeight: 1.03, marginBottom: 13, overflowWrap: "anywhere" }}>{graphic.title}</div>
        <div style={opening}><GraphicLayout graphic={graphic} accent={accent} /></div>
      </div>
    </div>
    <div style={{ position: "absolute", left: 34, right: 34, bottom: 17, height: 12, background: border }}>
      <div style={{ width: progress * 100 + "%", height: "100%", background: accent }} />
    </div>
  </AbsoluteFill>;
}

const defaultProps: GraphicProps = {
  frameCount: 30,
  graphic: { schemaVersion: "documentary-graphic.remotion-4.0.548.v1", family: "TIMELINE",
    title: "L’alarme 1202", items: [{ label: "1969", detail: "Descente" }, { label: "1202", detail: "Alerte de surcharge" }] },
};

function Root() {
  return <Composition id="DocumentaryGraphic" component={DocumentaryGraphic} width={720} height={400} fps={30}
    durationInFrames={30} defaultProps={defaultProps} calculateMetadata={({ props }) => ({ durationInFrames: props.frameCount })} />;
}

registerRoot(Root);
