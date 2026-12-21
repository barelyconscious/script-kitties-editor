import { describe, expect, it } from "vitest";
import {
  asWhole,
  compileAttribute,
  compileBinding,
  evaluateText,
  formatDefaultNumber,
  formatFixed,
  formatNumber,
  formatThousands,
  parseColorKey,
  rootsResolver,
} from "./guiBindingEval";

/** What the game shows for `binding` with `model` as the view's `$`. */
function show(binding: string, model: unknown): string {
  const compiled = compileBinding(binding, "text");
  if (!compiled.ok) throw new Error(compiled.problem);
  return evaluateText(
    compiled.segments,
    rootsResolver((s) => (s === "$" ? model : undefined)),
  ).text;
}

describe("numbers print as C++ std::to_chars prints a double", () => {
  it("prints the shortest round-trip text in fixed notation, never an exponent", () => {
    expect(formatDefaultNumber(7)).toBe("7");
    expect(formatDefaultNumber(0.5)).toBe("0.5");
    // JavaScript's String() agrees up to here; std::to_chars's default would say "1e+05".
    expect(formatDefaultNumber(100000)).toBe("100000");
    expect(formatDefaultNumber(-100000)).toBe("-100000");
    // String() switches to exponents from 1e21 and below 1e-6; the game doesn't.
    expect(formatDefaultNumber(1e21)).toBe("1000000000000000000000");
    expect(formatDefaultNumber(1e-7)).toBe("0.0000001");
    expect(formatDefaultNumber(1 / 3)).toBe("0.3333333333333333");
    // Whole numbers past 2^53 print the double's exact digits.
    expect(formatDefaultNumber(2 ** 53)).toBe("9007199254740992");
    expect(formatDefaultNumber(2 ** 70)).toBe("1180591620717411303424");
    expect(formatDefaultNumber(-0)).toBe("0");
    expect(formatDefaultNumber(Number.NaN)).toBe("nan");
    expect(formatDefaultNumber(-Number.POSITIVE_INFINITY)).toBe("-inf");
  });

  it("rounds fixed:N half to even on the exact value, where toFixed rounds up", () => {
    expect(formatFixed(2.5, 0)).toBe("2");
    expect(formatFixed(3.5, 0)).toBe("4");
    expect(formatFixed(0.125, 2)).toBe("0.12");
    // 1.005 is just under in binary, so both sides give 1.00.
    expect(formatFixed(1.005, 2)).toBe("1.00");
    expect(formatFixed(-0.4, 0)).toBe("-0");
    expect(formatFixed(1.23456, 3)).toBe("1.235");
    // nan and inf take the default text.
    expect(formatFixed(Number.NaN, 2)).toBe("nan");
  });

  it("rounds int and pct half away from zero (llround)", () => {
    expect(formatNumber(-2.5, "int", 0)).toBe("-3");
    expect(formatNumber(2.5, "int", 0)).toBe("3");
    expect(formatNumber(-0.4, "int", 0)).toBe("0");
    expect(formatNumber(0.005, "pct", 0)).toBe("1%");
    // Past long long's range int falls back to the default text.
    expect(formatNumber(1e30, "int", 0)).toBe("1000000000000000019884624838656");
  });

  it("groups thousands in fixed notation, exact for large integers", () => {
    expect(formatThousands(1e21)).toBe("1,000,000,000,000,000,000,000");
    expect(formatThousands(1250.5)).toBe("1,250.5");
    expect(formatThousands(0)).toBe("0");
    expect(formatThousands(-0)).toBe("0");
    expect(formatThousands(1e-7)).toBe("0.0000001");
    expect(formatThousands(Number.POSITIVE_INFINITY)).toBe("inf");
  });
});

describe("text segments", () => {
  it("changes ASCII letters only in upper and lower", () => {
    expect(show("{$.s|upper}", { s: "café" })).toBe("CAFé");
    expect(show("{$.b|upper}", { b: true })).toBe("TRUE");
  });

  it("shows a non-number under a numeric formatter as it is, and a table as nothing", () => {
    expect(show("{$.s|int}", { s: "abc" })).toBe("abc");
    expect(show("[{$.t}]", { t: [1, 2] })).toBe("[]");
  });

  it("indexes arrays 1-based, objects by name only, and never into a string", () => {
    expect(show("{$.a.1}", { a: ["x", "y"] })).toBe("x");
    expect(show("[{$.o.1}]", { o: { "1": "no" } })).toBe("[]");
    expect(show("[{$.s.len}]", { s: "str" })).toBe("[]");
  });

  it("drops one trailing dot in a path, as UString::Split does", () => {
    expect(show("{$.n.}", { n: 4 })).toBe("4");
  });
});

describe("whole numbers and colour keys", () => {
  it("rounds an Int binding half away from zero and reads a non-number as 0", () => {
    expect(asWhole(2.5)).toBe(3);
    expect(asWhole(-2.5)).toBe(-3);
    expect(asWhole("12")).toBe(0);
  });

  it("parses a bound colour key: four parts modulo 256, else a palette name, else transparent", () => {
    expect(parseColorKey("300, 1 ,x,255", {})).toBe("44,1,0,255");
    expect(parseColorKey("1,2,3,", {})).toBe("0,0,0,0");
    expect(parseColorKey("Red", { Red: "255,0,0,255" })).toBe("255,0,0,255");
  });
});

describe("compileAttribute (FAttributeBinding::Compile)", () => {
  const parse = () => "";
  it("refuses a formatter on a whole-value attribute and text around a condition", () => {
    expect(compileAttribute("visible", "{$.x|int}", parse)).toContain("formatter");
    expect(compileAttribute("visible", "x{$.x}", parse)).toContain("text around");
    expect(compileAttribute("text", "{$.x|int}", parse)).toBe("");
  });

  it("compiles a Dim or colour field by field", () => {
    expect(compileAttribute("position", "0,0,{$.x},{$.y}", parse)).toBe("");
    expect(compileAttribute("size", "0,0,{$.w}", parse)).toBe(
      "has 3 comma-separated values, not 4",
    );
    expect(compileAttribute("color", "{$.r},a,0,255", parse)).toBe(
      "field 2: 'a' isn't a whole number or a binding",
    );
    expect(compileAttribute("color", "{$.r|int},0,0,255", parse)).toContain("field 1:");
  });
});
