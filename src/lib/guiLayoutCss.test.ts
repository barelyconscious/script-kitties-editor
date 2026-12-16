import { describe, expect, it } from "vitest";
import { dragAttrs, parseLayoutDim } from "./guiGeometry";
import { layoutBox, ROOT_LAYOUT } from "./guiLayoutCss";
import { placeTooltip } from "./guiTooltipPlacement";

describe("layoutBox: placement (LLD §4)", () => {
  it("keeps today's rel + px geometry for a plain box", () => {
    const { style } = layoutBox("Panel", { position: "0.5,0,-185,578", size: "0,0,370,70" }, ROOT_LAYOUT);
    expect(style).toMatchObject({
      position: "absolute",
      left: "calc(50% + -185px)",
      top: "calc(0% + 578px)",
      width: "calc(0% + 370px)",
      height: "calc(0% + 70px)",
    });
    expect(style.transform).toBeUndefined();
  });

  it("maps an anchor to its point plus a pivot translate, the pixel part as the offset", () => {
    // The disclaimer's button: 578 px down from the top centre.
    const { style } = layoutBox(
      "Component",
      { anchor: "top", position: "0,0,0,578", size: "0,0,370,70" },
      ROOT_LAYOUT,
    );
    expect(style.left).toBe("calc(50% + 0px)");
    expect(style.top).toBe("calc(0% + 578px)");
    expect(style.transform).toBe("translate(-50%, 0%)");
  });

  it("ignores position's relative part when anchored, and lets pivot win over the anchor's", () => {
    const { style } = layoutBox(
      "Panel",
      { anchor: "bottom-right", pivot: "0,0", position: "0.3,0.3,-8,-8" },
      ROOT_LAYOUT,
    );
    expect(style.left).toBe("calc(100% + -8px)");
    expect(style.top).toBe("calc(100% + -8px)");
    expect(style.transform).toBeUndefined();
  });

  it("turns margin into a full stretch less the margins", () => {
    const { style } = layoutBox("Panel", { margin: "10,20,30,40" }, ROOT_LAYOUT);
    expect(style).toMatchObject({
      left: "calc(0% + 10px)",
      top: "calc(0% + 20px)",
      width: "calc(100% + -40px)",
      height: "calc(100% + -60px)",
    });
  });

  it("maps minSize/maxSize to CSS min/max and padding to CSS padding", () => {
    const { style, childLayout } = layoutBox(
      "Panel",
      { size: "1,0,0,40", minSize: "100,0", maxSize: "900,0", padding: "6,4,5,3" },
      ROOT_LAYOUT,
    );
    expect(style.minWidth).toBe("100px");
    expect(style.maxWidth).toBe("900px");
    expect(style.minHeight).toBeUndefined();
    expect(style.padding).toBe("4px 5px 3px 6px");
    expect(childLayout).toEqual({ kind: "box", pad: [6, 4, 5, 3] });
  });

  it("places an absolute child against its parent's content box (inside the padding)", () => {
    const { style } = layoutBox("Panel", { position: "0.5,0,2,3", size: "1,0,0,10" }, {
      kind: "box",
      pad: [6, 4, 5, 3],
    });
    expect(style.left).toBe("calc(6px + 0.5 * (100% - 11px) + 2px)");
    expect(style.top).toBe("calc(4px + 0 * (100% - 7px) + 3px)");
    expect(style.width).toBe("calc(0px + 1 * (100% - 11px) + 0px)");
  });
});

describe("layoutBox: auto (LLD §4, LAY-5)", () => {
  it("sizes an auto Text to max-content, capped by the parent's content box and maxSize", () => {
    const { style } = layoutBox("Text", { size: "0,0,auto,auto", maxSize: "400,0" }, ROOT_LAYOUT);
    expect(style.width).toBe("max-content");
    expect(style.maxWidth).toBe("min(100%, 400px)");
    expect(style.height).toBe("auto");
    expect(style.display).toBeUndefined();
  });

  it("makes a non-Stack auto container a one-cell grid whose pixel-placed children flow", () => {
    const parent = layoutBox("Panel", { size: "0,0,auto,32", padding: "6,4,5,4" }, ROOT_LAYOUT);
    expect(parent.style.display).toBe("grid");
    expect(parent.childLayout).toEqual({ kind: "autoBox", pad: [6, 4, 5, 4] });

    const pixel = layoutBox("Text", { position: "0,0,3,2", size: "0,0,auto,20" }, parent.childLayout);
    expect(pixel.style).toMatchObject({
      position: "relative",
      gridArea: "1 / 1",
      marginLeft: "3px",
      marginTop: "2px",
      width: "fit-content",
      height: "20px",
    });

    // Placed relative to the auto box: stays absolute, so it doesn't size it.
    const relative = layoutBox("Panel", { size: "1,0,0,4" }, parent.childLayout);
    expect(relative.style.position).toBe("absolute");
  });
});

describe("layoutBox: Stack (LLD §4, LAY-4)", () => {
  it("maps direction, spacing, align and wrap to flexbox", () => {
    const { style, childLayout } = layoutBox(
      "Stack",
      { direction: "horizontal", spacing: "6", align: "center", wrap: "true", size: "0,0,auto,auto" },
      ROOT_LAYOUT,
    );
    expect(style).toMatchObject({
      display: "flex",
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      alignContent: "flex-start",
      gap: "6px",
      width: "max-content",
    });
    expect(childLayout).toEqual({ kind: "stack", vertical: false, align: "center" });
  });

  it("places a child along the Stack with its offset as a gap and across as a shift", () => {
    const { style } = layoutBox("Text", { position: "0,0,4,-3", size: "0,0,auto,20" }, {
      kind: "stack",
      vertical: false,
      align: "start",
    });
    expect(style).toMatchObject({
      position: "relative",
      marginLeft: "4px",
      top: "-3px",
      width: "auto",
      height: "calc(0% + 20px)",
      flexShrink: 1,
    });
  });

  it("stretches a child across unless it anchors across, which overrides align", () => {
    const stack = { kind: "stack" as const, vertical: true, align: "stretch" as const };
    expect(layoutBox("Panel", { size: "0,0,50,10" }, stack).style.width).toBeUndefined();
    const anchored = layoutBox("Panel", { anchor: "right", size: "0,0,50,10" }, stack).style;
    expect(anchored.width).toBe("calc(0% + 50px)");
    expect(anchored.alignSelf).toBe("flex-end");
  });
});

describe("layoutBox: Text overflow (LAY-6)", () => {
  it("clips to one line with an ellipsis, or keeps one line for wrap=false", () => {
    expect(layoutBox("Text", { overflow: "ellipsis" }, ROOT_LAYOUT).style).toMatchObject({
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });
    expect(layoutBox("Text", { wrap: "false" }, ROOT_LAYOUT).style.whiteSpace).toBe("nowrap");
    expect(layoutBox("Text", { overflow: "wrap" }, ROOT_LAYOUT).style.whiteSpace).toBeUndefined();
  });
});

describe("parseLayoutDim: the game's field grammar", () => {
  it("reads pixels as whole numbers and notes auto", () => {
    expect(parseLayoutDim(" 0.5 , 0, -8, auto")).toEqual({
      relX: 0.5,
      relY: 0,
      absX: -8,
      absY: 0,
      autoX: false,
      autoY: true,
    });
  });

  it("reads what the game refuses (12.5 px, 0x10, a token) as 0", () => {
    expect(parseLayoutDim("0x10,0,12.5,{$.h}")).toMatchObject({ relX: 0, absX: 0, absY: 0 });
  });
});

describe("dragAttrs (LLD §4: the editor writes anchor plus pixel offset)", () => {
  it("moves position's offset half for a plain element", () => {
    expect(dragAttrs({ position: "0.5,0,10,10" }, 5, -3, false)).toEqual({
      position: "0.5,0,15,7",
    });
  });

  it("writes an anchored element as 0,0 plus the offset from its anchor", () => {
    expect(dragAttrs({ anchor: "top", position: "0.5,0,0,578" }, 4.4, 2, false)).toEqual({
      position: "0,0,4,580",
    });
  });

  it("shifts margins rather than adding a position beside them", () => {
    expect(dragAttrs({ margin: "10,10,10,10" }, 5, -2, false)).toEqual({
      margin: "15,8,5,12",
    });
  });

  it("writes nothing inside a Stack, which places its children", () => {
    expect(dragAttrs({ position: "0,0,0,0" }, 5, 5, true)).toBeNull();
  });
});

describe("placeTooltip (XGUI::PlaceTooltip)", () => {
  const owner = { x: 100, y: 100, width: 50, height: 20 };

  it("goes right of its owner, top-aligned, when it fits", () => {
    expect(placeTooltip(owner, 200, 80, 1280, 768)).toEqual({ x: 158, y: 100 });
  });

  it("goes left when the right side doesn't fit", () => {
    const right = { x: 1100, y: 100, width: 50, height: 20 };
    expect(placeTooltip(right, 200, 80, 1280, 768)).toEqual({ x: 892, y: 100 });
  });

  it("slides along onto the canvas near the bottom edge", () => {
    const low = { x: 100, y: 740, width: 50, height: 20 };
    expect(placeTooltip(low, 200, 80, 1280, 768)).toEqual({ x: 158, y: 688 });
  });
});
