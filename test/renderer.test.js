const assert = require("node:assert/strict");
const test = require("node:test");
const { MODEL_LABELS } = require("../src/plugin/presentation.js");
const renderer = require("../src/plugin/usage-image-renderer.js");
const {
  BACKGROUNDS,
  BAR_HEIGHT,
  BAR_OFFSET,
  BAR_WIDTH,
  CANVAS_SIZE,
  createUsageImage,
  escapeXml,
  estimateTextWidth,
  fitFontSize,
  FOOTER_Y,
  HEADER_SIZE,
  MESSAGE_Y,
  PANEL_FILLS,
  PANEL_HEIGHT,
  PANEL_RADIUS,
  PANEL_WIDTH,
  PANEL_X,
  PANEL_Y,
  ROW_LABEL_SIZE,
  ROW_LABEL_X,
  ROW_PERCENT_SIZE,
  ROW_VALUE_BASELINE,
  ROW_VALUE_SIZE,
  ROW_VALUE_X,
  SHARE_FILLS,
  TEXT_MAX_WIDTH,
} = renderer;

const DATA_URI_PREFIX = "data:image/svg+xml;base64,";
// The bar starts at ROW_LABEL_X and the value is end-anchored at ROW_VALUE_X, so
// the room left after the bar and a 12px breathing gap is the value's budget.
const VALUE_MAX_WIDTH = ROW_VALUE_X - ROW_LABEL_X - BAR_WIDTH - 12;

// Glyph envelope ratios from the design document's vertical fit section: a
// bold Arial glyph reaches 0.75em above and 0.22em below its baseline.
const ASCENT_RATIO = 0.75;
const DESCENT_RATIO = 0.22;
const ELEMENT_PATTERN = /<(text|rect)\b([^>]*?)(?:\/>|>([^<]*)<\/text>)/g;

const XML_NAME = "[A-Za-z_][A-Za-z0-9_.:-]*";
const OPENING_TAG_PATTERN = new RegExp(`^(${XML_NAME})`);
const CLOSING_TAG_PATTERN = new RegExp(`^/\\s*(${XML_NAME})\\s*$`);
const ATTRIBUTE_PATTERN = new RegExp(`\\s+(${XML_NAME})="([^"]*)"`, "y");
const ENTITY_PATTERN = /^&(amp|lt|gt|quot|apos);/;
const ENTITY_MAX_LENGTH = "&quot;".length;

function findBareAmpersand(svg) {
  let index = svg.indexOf("&");
  while (index !== -1) {
    if (!ENTITY_PATTERN.test(svg.slice(index, index + ENTITY_MAX_LENGTH))) return index;
    index = svg.indexOf("&", index + 1);
  }
  return -1;
}

// The host decodes the image/svg+xml data uri with an XML parser, so the svg must
// be well-formed xml: a valueless attribute, an unclosed tag or a raw "&" is a
// fatal parse error that silently blanks the key. Node has no xml parser in its
// standard library, so this walks the tags with a stack instead of a regex.
function assertWellFormedSvg(svg) {
  assert.equal(typeof svg, "string", "the checker needs an svg string");
  assert.equal(svg.startsWith("<"), true, "an svg document must start with a tag");
  assert.equal(svg.endsWith(">"), true, "an svg document must end with a tag");
  const bareAmpersand = findBareAmpersand(svg);
  assert.equal(bareAmpersand === -1, true, `unescaped & at offset ${bareAmpersand}`);

  const stack = [];
  let roots = 0;
  let cursor = 0;
  while (cursor < svg.length) {
    const open = svg.indexOf("<", cursor);
    if (open === -1) break;
    const close = svg.indexOf(">", open);
    assert.notEqual(close, -1, `unterminated tag at offset ${open}`);
    const inner = svg.slice(open + 1, close);

    if (inner.startsWith("/")) {
      const name = CLOSING_TAG_PATTERN.exec(inner)?.[1];
      assert.notEqual(name, undefined, `malformed closing tag <${inner}>`);
      assert.equal(stack.length > 0, true, `closing </${name}> without an open tag`);
      assert.equal(stack[stack.length - 1], name, `closing </${name}> does not match <${stack[stack.length - 1]}>`);
      stack.pop();
    } else {
      const selfClosing = inner.endsWith("/");
      const body = selfClosing ? inner.slice(0, -1) : inner;
      const name = OPENING_TAG_PATTERN.exec(body)?.[1];
      assert.notEqual(name, undefined, `malformed opening tag <${inner}>`);
      const attributes = body.slice(name.length);
      let offset = 0;
      while (offset < attributes.length) {
        ATTRIBUTE_PATTERN.lastIndex = offset;
        const attribute = ATTRIBUTE_PATTERN.exec(attributes);
        assert.notEqual(attribute, null, `attribute ${JSON.stringify(attributes.slice(offset))} of <${name}> is not name="value"`);
        assert.equal(attribute[2].includes("<"), false, `raw < in the value of ${attribute[1]}`);
        offset = ATTRIBUTE_PATTERN.lastIndex;
      }
      if (stack.length === 0) roots += 1;
      if (!selfClosing) stack.push(name);
    }
    cursor = close + 1;
  }
  assert.equal(stack.length, 0, `unclosed <${stack.join(">, <")}>`);
  assert.equal(roots, 1, `expected exactly one root element, found ${roots}`);
}

function decode(image) {
  assert.equal(typeof image, "string");
  assert.equal(image.startsWith(DATA_URI_PREFIX), true);
  const svg = Buffer.from(image.slice(DATA_URI_PREFIX.length), "base64").toString("utf8");
  assertWellFormedSvg(svg);
  return svg;
}

function elements(svg) {
  return [...svg.matchAll(ELEMENT_PATTERN)].map((match) => {
    const attributes = {};
    for (const attribute of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      attributes[attribute[1]] = attribute[2] ?? "";
    }
    return { tag: match[1], attributes, text: match[3] ?? "" };
  });
}

function byHook(svg, hook, value) {
  return elements(svg).filter((element) => Object.hasOwn(element.attributes, hook)
    && (value === undefined || element.attributes[hook] === String(value)));
}

function single(svg, hook, value) {
  const found = byHook(svg, hook, value);
  assert.equal(found.length, 1, `expected one ${hook}="${value}" element`);
  return found[0];
}

function row(modelId, label, percent, credits, planPercent) {
  return { modelId, label, percent, credits, planPercent };
}

function usageView(rows, extra = {}) {
  return { state: 1, header: "NaN - 30%", rows, message: null, footer: "", ...extra };
}

// The live account of 2026-12-10 against the 14000-credit plan: each row's
// exact plan percentage drives the bar width and the colour band, and the
// displayed percent is only the rounded text.
const THREE_ROWS = [
  row("deepseek-v4-pro", "deepseek pro", 19, 2647.2, 2647.2 / 14000 * 100),
  row("glm5.3-flash", "glm5.3 flash", 7, 933.5, 933.5 / 14000 * 100),
  row("deepseek-v4-flash", "deepseek v4", 4, 603.7, 603.7 / 14000 * 100),
];

test("keeps the frozen renderer constants", () => {
  assert.equal(CANVAS_SIZE, 196);
  assert.equal(TEXT_MAX_WIDTH, 168);
  assert.equal(HEADER_SIZE, 22);
  assert.equal(renderer.HEADER_TEXT, undefined, "HEADER_TEXT is replaced by the dynamic view.header");
  assert.equal(ROW_LABEL_SIZE, 20);
  assert.equal(ROW_LABEL_X, 14);
  assert.equal(ROW_VALUE_X, 182);
  assert.equal(ROW_VALUE_SIZE, 22);
  assert.equal(ROW_PERCENT_SIZE, 18);
  assert.deepEqual(SHARE_FILLS, { green: "#3fb950", amber: "#d29922", red: "#f85149" });
  assert.equal(Object.isFrozen(SHARE_FILLS), true);
  assert.equal(BAR_OFFSET, 26);
  assert.equal(BAR_HEIGHT, 12);
  assert.equal(BAR_WIDTH, 99);
  assert.equal(FOOTER_Y, 188);
  assert.equal(MESSAGE_Y, 101);
  assert.deepEqual(BACKGROUNDS, { 1: "#0d1117", 2: "#3b2600", 3: "#341216" });
});

test("keeps the frozen panel geometry", () => {
  assert.deepEqual(PANEL_Y, [35, 82, 129]);
  assert.equal(PANEL_HEIGHT, 44);
  assert.equal(PANEL_X, 6);
  assert.equal(PANEL_WIDTH, 184);
  assert.equal(PANEL_RADIUS, 8);
  assert.deepEqual(PANEL_FILLS, { 1: "#21262d", 2: "#5a3e00" });
  // The panels span 35-79, 82-126 and 129-173.
  assert.deepEqual(PANEL_Y.map((y) => y + PANEL_HEIGHT), [79, 126, 173]);
  // ROW_VALUE_BASELINE is PANEL_Y + 40, and the label baseline is PANEL_Y + 17.
  assert.deepEqual(ROW_VALUE_BASELINE, [75, 122, 169]);
  assert.deepEqual(PANEL_Y.map((y) => y + 40), ROW_VALUE_BASELINE);
  assert.deepEqual(PANEL_Y.map((y) => y + 17), [52, 99, 146]);
});

test("auto-fits a 14000 credit value below the row value size", () => {
  const natural = estimateTextWidth("14000", ROW_VALUE_SIZE);
  assert.ok(Math.abs(natural - 61.16) < 1e-9);
  assert.ok(natural > VALUE_MAX_WIDTH, "14000 must not fit at the design size");

  const size = fitFontSize("14000", ROW_VALUE_SIZE, VALUE_MAX_WIDTH);
  assert.ok(size < ROW_VALUE_SIZE);
  assert.ok(Math.abs(size - 20.5) < 1e-9);
  assert.ok(estimateTextWidth("14000", size) <= VALUE_MAX_WIDTH);
});

test("returns null for a missing view or a state without a background", () => {
  for (const view of [undefined, null, {}, { rows: [] }, { state: 0 }, { state: 4 }, { state: 9 }, { state: "idle" }]) {
    assert.equal(createUsageImage(view), null);
  }
});

test("encodes the svg as a base64 data uri with the frozen canvas", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  assert.equal(svg.startsWith("<svg xmlns=\"http://www.w3.org/2000/svg\""), true);
  assert.match(svg, /width="196" height="196" viewBox="0 0 196 196"/);
  assert.match(svg, /<clipPath id="key-shape"><rect width="196" height="196" rx="12"\/><\/clipPath>/);
  assert.match(svg, /clip-path="url\(#key-shape\)"/);
  assert.equal(svg.endsWith("</svg>"), true);
});

test("uses the background colour of each state", () => {
  assert.equal(decode(createUsageImage(usageView(THREE_ROWS))).includes('fill="#0d1117"'), true);
  assert.equal(
    decode(createUsageImage({ state: 2, header: "NaN - 30%", rows: THREE_ROWS, message: null, footer: "" })).includes('fill="#3b2600"'),
    true,
  );
  assert.equal(
    decode(createUsageImage({ state: 3, header: "", rows: [], message: "NO QUOTA", footer: "" })).includes('fill="#341216"'),
    true,
  );
});

test("draws view.header only when there are rows and the header is a non-empty string", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS, { footer: "RESET DEC 12 - 9808" })));
  const header = single(svg, "data-header");
  const footer = single(svg, "data-footer");

  assert.equal(header.tag, "text");
  assert.equal(header.text, "NaN - 30%");
  assert.equal(header.attributes["font-size"], String(HEADER_SIZE));
  assert.equal(header.attributes["font-family"], "Arial, sans-serif");
  assert.equal(header.attributes["font-weight"], "700");
  assert.equal(header.attributes.fill, "#8b949e");
  assert.equal(header.attributes.y, "26");

  // Same anchor and same anchor x as the footer, but its own baseline.
  assert.equal(header.attributes["text-anchor"], "middle");
  assert.equal(header.attributes.x, "98");
  assert.equal(header.attributes.x, footer.attributes.x);
  assert.equal(header.attributes["text-anchor"], footer.attributes["text-anchor"]);
  assert.notEqual(header.attributes.y, footer.attributes.y);

  for (const headerValue of ["", undefined, null, 42]) {
    const withoutHeader = decode(createUsageImage(usageView(THREE_ROWS, { header: headerValue })));
    assert.equal(withoutHeader.includes("data-header"), false, `header = ${headerValue}`);
  }

  for (const view of [
    { state: 3, header: "NaN - 30%", rows: [], message: "NO QUOTA", footer: "" },
    { state: 3, header: "NaN - 30%", rows: [], message: "NO QUOTA", footer: "RESET DEC 12 - 9808" },
  ]) {
    assert.equal(decode(createUsageImage(view)).includes("data-header"), false);
  }
});

test("measures the header inside the safe width at its design size", () => {
  const headerText = "NaN - 30%";
  const width = estimateTextWidth(headerText, HEADER_SIZE);
  assert.ok(Math.abs(width - 107.58) < 1e-9);
  assert.ok(width <= TEXT_MAX_WIDTH);

  const header = single(decode(createUsageImage(usageView(THREE_ROWS))), "data-header");
  assert.equal(header.attributes["font-size"], String(HEADER_SIZE));
  assert.equal(estimateTextWidth(header.text, HEADER_SIZE), width);

  // A longer header shrinks instead of overflowing, and never below the safe width.
  const shrunk = fitFontSize(`${headerText} EXTRA`, HEADER_SIZE, TEXT_MAX_WIDTH);
  assert.ok(shrunk < HEADER_SIZE);
  assert.ok(estimateTextWidth(`${headerText} EXTRA`, shrunk) <= TEXT_MAX_WIDTH);
});

test("keeps the taller header clear of the first panel", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  const header = single(svg, "data-header");
  const panel = single(svg, "data-row-panel", 0);
  const label = single(svg, "data-row-label", 0);
  const headerY = Number(header.attributes.y);
  const headerSize = Number(header.attributes["font-size"]);
  const panelTop = Number(panel.attributes.y);
  const labelY = Number(label.attributes.y);
  const labelSize = Number(label.attributes["font-size"]);

  const headerTop = headerY - ASCENT_RATIO * headerSize;
  const headerBottom = headerY + DESCENT_RATIO * headerSize;
  const labelTop = labelY - ASCENT_RATIO * labelSize;

  assert.equal(headerTop, 9.5);
  assert.ok(Math.abs(headerBottom - 30.84) < 1e-9);
  assert.equal(panelTop, 35);
  assert.ok(Math.abs(panelTop - headerBottom - 4.16) < 1e-9);
  // Row 0's label now carries a 63% share on its line, so it renders at 19.23px.
  assert.ok(Math.abs(labelSize - 19.23) < 1e-9);
  assert.ok(Math.abs(labelTop - 37.5775) < 1e-9);
  assert.ok(headerBottom < panelTop);
  assert.ok(panelTop < labelTop);
});

test("draws a panel, label, share, track, fill and value per row", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  const bandColours = [SHARE_FILLS.green, SHARE_FILLS.green, SHARE_FILLS.green];
  for (let index = 0; index < PANEL_Y.length; index += 1) {
    const panel = single(svg, "data-row-panel", index);
    const label = single(svg, "data-row-label", index);
    const percent = single(svg, "data-row-percent", index);
    const track = single(svg, "data-row-bar-track", index);
    const fill = single(svg, "data-row-bar-fill", index);
    const value = single(svg, "data-row-value", index);
    const panelY = PANEL_Y[index];
    const barY = panelY + BAR_OFFSET;

    assert.equal(panel.tag, "rect");
    assert.equal(panel.attributes.x, String(PANEL_X));
    assert.equal(panel.attributes.y, String(panelY));
    assert.equal(panel.attributes.width, String(PANEL_WIDTH));
    assert.equal(panel.attributes.height, String(PANEL_HEIGHT));
    assert.equal(panel.attributes.rx, String(PANEL_RADIUS));
    assert.equal(panel.attributes.fill, PANEL_FILLS[1]);

    assert.equal(label.tag, "text");
    assert.equal(label.attributes.x, String(ROW_LABEL_X));
    assert.equal(label.attributes.y, String(panelY + 17));
    assert.equal(label.attributes["text-anchor"], "start");
    assert.equal(label.attributes.fill, "#c9d1d9");
    assert.equal(label.text, THREE_ROWS[index].label);

    // The percentage sits end-anchored at ROW_VALUE_X on the label's baseline,
    // at its own size, in the band colour of the row's exact plan percentage.
    assert.equal(percent.tag, "text");
    assert.equal(percent.attributes.x, String(ROW_VALUE_X));
    assert.equal(percent.attributes.y, String(panelY + 17));
    assert.equal(percent.attributes["text-anchor"], "end");
    assert.equal(percent.attributes["font-size"], String(ROW_PERCENT_SIZE));
    assert.equal(percent.attributes.fill, bandColours[index]);
    assert.equal(percent.text, `${THREE_ROWS[index].percent}%`);

    assert.equal(track.tag, "rect");
    assert.equal(track.attributes.x, String(ROW_LABEL_X));
    assert.equal(track.attributes.y, String(barY));
    assert.equal(track.attributes.width, String(BAR_WIDTH));
    assert.equal(track.attributes.height, String(BAR_HEIGHT));
    assert.equal(track.attributes.fill, "#30363d");

    assert.equal(fill.tag, "rect");
    assert.equal(fill.attributes.x, String(ROW_LABEL_X));
    assert.equal(fill.attributes.y, String(barY));
    assert.equal(fill.attributes.width, String(Number((BAR_WIDTH * THREE_ROWS[index].planPercent / 100).toFixed(3))));
    assert.equal(fill.attributes.height, String(BAR_HEIGHT));
    assert.equal(fill.attributes.fill, bandColours[index]);

    assert.equal(value.tag, "text");
    assert.equal(value.attributes.x, String(ROW_VALUE_X));
    assert.equal(value.attributes.y, String(panelY + 40));
    assert.equal(value.attributes["text-anchor"], "end");
    assert.equal(value.attributes.fill, "#ffffff");
    assert.equal(value.text, String(Math.round(THREE_ROWS[index].credits)));
  }

  assert.equal(byHook(svg, "data-row-label", 3).length, 0);
});

test("draws a rounded panel per row at the frozen geometry", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  assert.deepEqual(
    byHook(svg, "data-row-panel").map((panel) => panel.attributes.y),
    ["35", "82", "129"],
  );
  for (const panel of byHook(svg, "data-row-panel")) {
    assert.equal(panel.tag, "rect");
    assert.equal(panel.attributes.x, "6");
    assert.equal(panel.attributes.width, "184");
    assert.equal(panel.attributes.height, "44");
    assert.equal(panel.attributes.rx, "8");
  }
  assert.equal(byHook(svg, "data-row-panel", 3).length, 0);
});

test("fills the panel from the state and draws none for a state without a fill", () => {
  const stateOne = decode(createUsageImage(usageView(THREE_ROWS)));
  assert.deepEqual(
    byHook(stateOne, "data-row-panel").map((panel) => panel.attributes.fill),
    ["#21262d", "#21262d", "#21262d"],
  );

  const stateTwo = decode(createUsageImage({ state: 2, header: "NaN - 99%", rows: THREE_ROWS, message: null, footer: "" }));
  assert.deepEqual(
    byHook(stateTwo, "data-row-panel").map((panel) => panel.attributes.fill),
    ["#5a3e00", "#5a3e00", "#5a3e00"],
  );
  assert.equal(stateTwo.includes('fill="#21262d"'), false);

  // State 3 has no fill entry, so even a defensive row list must render no panel
  // at all rather than fill="undefined"; the rows themselves still render.
  const stateThree = decode(createUsageImage({ state: 3, header: "", rows: THREE_ROWS, message: null, footer: "" }));
  assert.equal(stateThree.includes("data-row-panel"), false);
  assert.equal(stateThree.includes("undefined"), false);
  assert.equal(byHook(stateThree, "data-row-label").length, 3);
  assert.equal(byHook(stateThree, "data-row-bar-track").length, 3);
});

test("draws no panel or bar in the unavailable states", () => {
  for (const view of [
    { state: 3, header: "", rows: [], message: "NO QUOTA", footer: "" },
    { state: 3, header: "", rows: [], message: "NO QUOTA", footer: "RESET DEC 12 - 9808" },
    { state: 1, header: "", rows: [], message: "NO QUOTA", footer: "" },
    { state: 2, header: "", rows: [], message: "NO QUOTA", footer: "" },
  ]) {
    const svg = decode(createUsageImage(view));
    assert.equal(svg.includes("data-row-panel"), false);
    assert.equal(svg.includes("data-row-bar"), false);
    assert.equal(svg.includes("data-row-label"), false);
  }
});

test("thickens the bar to twelve pixels inside the panel", () => {
  assert.equal(BAR_HEIGHT, 12);
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  for (let index = 0; index < PANEL_Y.length; index += 1) {
    const barY = PANEL_Y[index] + BAR_OFFSET;
    const track = single(svg, "data-row-bar-track", index);
    const fill = single(svg, "data-row-bar-fill", index);

    assert.equal(barY, [61, 108, 155][index]);
    assert.equal(track.attributes.x, String(ROW_LABEL_X));
    assert.equal(track.attributes.y, String(barY));
    assert.equal(track.attributes.width, String(BAR_WIDTH));
    assert.equal(track.attributes.height, "12");
    assert.equal(track.attributes.fill, "#30363d");

    assert.equal(fill.attributes.x, String(ROW_LABEL_X));
    assert.equal(fill.attributes.y, String(barY));
    assert.equal(fill.attributes.height, "12");
    assert.equal(fill.attributes.fill, [SHARE_FILLS.green, SHARE_FILLS.green, SHARE_FILLS.green][index]);

    // The bar stays inside its own panel.
    assert.ok(Number(track.attributes.y) >= PANEL_Y[index]);
    assert.ok(Number(track.attributes.y) + Number(track.attributes.height) <= PANEL_Y[index] + PANEL_HEIGHT);
  }
});

test("emits the panel, label, share, track, fill and value in that order per row", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  const attributes = [...svg.matchAll(/data-row-[a-z-]+="\d"/g)].map((match) => match[0]);
  const expected = [];
  for (let index = 0; index < PANEL_Y.length; index += 1) {
    expected.push(
      `data-row-panel="${index}"`,
      `data-row-label="${index}"`,
      `data-row-percent="${index}"`,
      `data-row-bar-track="${index}"`,
      `data-row-bar-fill="${index}"`,
      `data-row-value="${index}"`,
    );
  }
  assert.deepEqual(attributes, expected);
});

test("keeps the row content inside its forty-four pixel panel", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS, { footer: "RESET DEC 12 - 9808" })));
  const footer = single(svg, "data-footer");
  const footerCeiling = Number(footer.attributes.y) - ASCENT_RATIO * Number(footer.attributes["font-size"]);

  const labelY = Number(single(svg, "data-row-label", 0).attributes.y);
  const labelSize = Number(single(svg, "data-row-label", 0).attributes["font-size"]);
  const labelTop = labelY - ASCENT_RATIO * labelSize;
  const labelBottom = labelY + DESCENT_RATIO * labelSize;
  const percent = single(svg, "data-row-percent", 0);
  const percentTop = Number(percent.attributes.y) - ASCENT_RATIO * ROW_PERCENT_SIZE;
  const percentBottom = Number(percent.attributes.y) + DESCENT_RATIO * ROW_PERCENT_SIZE;
  const barTop = Number(single(svg, "data-row-bar-track", 0).attributes.y);
  const barBottom = barTop + BAR_HEIGHT;
  const valueY = Number(single(svg, "data-row-value", 0).attributes.y);
  const valueTop = valueY - ASCENT_RATIO * ROW_VALUE_SIZE;

  assert.ok(Math.abs(labelSize - 19.23) < 1e-9);
  assert.ok(Math.abs(labelTop - 37.5775) < 1e-9);
  assert.ok(Math.abs(labelBottom - 56.2306) < 1e-9);
  assert.equal(barTop, 61);
  assert.equal(barBottom, 73);
  assert.ok(Math.abs(valueTop - 58.5) < 1e-9);
  assert.equal(valueY, 75);

  assert.ok(labelTop > PANEL_Y[0]);
  // The share shares the label's baseline and stays inside the panel above the bar.
  assert.equal(Number(percent.attributes.y), labelY);
  assert.ok(percentTop > PANEL_Y[0]);
  assert.ok(percentBottom < barTop);
  assert.ok(barTop > labelBottom);
  assert.ok(valueY < PANEL_Y[0] + PANEL_HEIGHT);
  // The value shares the bar's line: its centre sits on the bar's centre.
  assert.ok(Math.abs((valueTop + valueY) / 2 - (barTop + barBottom) / 2) <= 0.25);

  const lastPanelBottom = PANEL_Y[2] + PANEL_HEIGHT;
  assert.equal(lastPanelBottom, 173);
  assert.ok(Math.abs(footerCeiling - 176.75) < 1e-9);
  assert.ok(Math.abs(footerCeiling - lastPanelBottom - 3.75) < 1e-9);
  assert.ok(lastPanelBottom < footerCeiling);
});

test("keeps data-row-value for the credits and adds data-row-percent for the plan percentage", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  assert.equal(byHook(svg, "data-row-value").length, 3);
  assert.equal(byHook(svg, "data-row-percent").length, 3);
  assert.equal(byHook(svg, "data-row-percent", 0).length, 1);
});

test("renders a freshly renewed period as three green zero rows", () => {
  const rows = [
    row("deepseek-v4-pro", "deepseek pro", 0, 2, 2 / 14000 * 100),
    row("glm5.3-flash", "glm5.3 flash", 0, 0, 0),
    row("deepseek-v4-flash", "deepseek v4", 0, 0, 0),
  ];
  const svg = decode(createUsageImage(usageView(rows, { header: "NaN - 0%" })));

  const fills = byHook(svg, "data-row-bar-fill");
  assert.equal(fills.length, 3);
  assert.equal(fills[0].attributes.width, "0.014");
  assert.equal(fills[1].attributes.width, "0");
  assert.equal(fills[2].attributes.width, "0");
  for (const fill of fills) {
    assert.equal(fill.attributes.fill, SHARE_FILLS.green);
  }
  assert.deepEqual(
    byHook(svg, "data-row-percent").map((percent) => percent.text),
    ["0%", "0%", "0%"],
  );
  assert.deepEqual(
    byHook(svg, "data-row-value").map((value) => value.text),
    ["2", "0", "0"],
  );
});

test("sizes the bar fill from the exact plan percentage", () => {
  const cases = [
    [0, 0, "0"],
    [8, 8.1, "8.019"],
    [1, 1.3, "1.287"],
    [63, 63.14584227851725, "62.514"],
    [33, 33.333, "33"],
    [100, 100, "99"],
  ];
  for (const [percent, planPercent, expectedWidth] of cases) {
    const svg = decode(
      createUsageImage(usageView([row("glm5.3", "glm5.3", percent, 7.8, planPercent)])),
    );
    const fill = single(svg, "data-row-bar-fill", 0);
    assert.equal(fill.attributes.width, expectedWidth);
    assert.equal(fill.attributes.x, String(ROW_LABEL_X));
    assert.equal(fill.attributes.y, String(PANEL_Y[0] + BAR_OFFSET));
  }
});

test("clamps the bar fill to the display range", () => {
  const over = single(decode(createUsageImage(usageView([row("m", "m", 100, 50, 140.6)]))), "data-row-bar-fill", 0);
  assert.equal(over.attributes.width, "99");

  const below = single(decode(createUsageImage(usageView([row("m", "m", 0, 50, -20)]))), "data-row-bar-fill", 0);
  assert.equal(below.attributes.width, "0");
});

test("picks the band from the exact unrounded plan percentage", () => {
  const cases = [
    [0, SHARE_FILLS.green],
    [50, SHARE_FILLS.green],
    [50.001, SHARE_FILLS.amber],
    [80, SHARE_FILLS.amber],
    [80.001, SHARE_FILLS.red],
    [100, SHARE_FILLS.red],
    [140.6, SHARE_FILLS.red],
  ];
  for (const [planPercent, colour] of cases) {
    const percent = Math.max(0, Math.min(100, Math.round(planPercent)));
    const svg = decode(
      createUsageImage(usageView([row("glm5.3", "glm5.3", percent, 7.8, planPercent)])),
    );
    assert.equal(single(svg, "data-row-bar-fill", 0).attributes.fill, colour, `plan ${planPercent}`);
    assert.equal(single(svg, "data-row-percent", 0).attributes.fill, colour, `plan ${planPercent}`);
  }
});

test("colours from the exact plan percentage even when the rounded percent sits in the lower band", () => {
  // A 50.4% plan percentage rounds to a displayed 50% but is still above the
  // green band.
  const svg = decode(createUsageImage(usageView([row("m", "m", 50, 7.8, 50.4)])));
  assert.equal(single(svg, "data-row-percent", 0).text, "50%");
  assert.equal(single(svg, "data-row-bar-fill", 0).attributes.fill, SHARE_FILLS.amber);
  assert.equal(single(svg, "data-row-percent", 0).attributes.fill, SHARE_FILLS.amber);
});

test("keeps the credits white and the label grey regardless of the band", () => {
  const svg = decode(createUsageImage(usageView([row("m", "m", 100, 14000, 99.9)])));
  assert.equal(single(svg, "data-row-value", 0).attributes.fill, "#ffffff");
  assert.equal(single(svg, "data-row-label", 0).attributes.fill, "#c9d1d9");
});

test("draws no percentage text or fill when the exact plan percentage is unknown", () => {
  for (const planPercent of [Number.NaN, undefined, null, Number.POSITIVE_INFINITY, "63.1"]) {
    const svg = decode(createUsageImage(usageView([row("glm5.3", "glm5.3", 63, 7.8, planPercent)])));
    assert.equal(byHook(svg, "data-row-bar-fill", 0).length, 0);
    assert.equal(byHook(svg, "data-row-percent", 0).length, 0);
    assert.equal(byHook(svg, "data-row-bar-track", 0).length, 1);
    assert.equal(single(svg, "data-row-value", 0).text, "8");
  }
});

test("carries the rounded integer credits on the bar's line", () => {
  const svg = decode(createUsageImage(usageView([row("glm5.3", "glm5.3", 0, 7.8, 0.19)])));
  const value = single(svg, "data-row-value", 0);
  assert.equal(value.text, "8");
  assert.equal(value.attributes.y, String(ROW_VALUE_BASELINE[0]));
  assert.equal(value.attributes.y, "75");
  assert.equal(value.attributes["font-size"], String(ROW_VALUE_SIZE));
  assert.equal(value.attributes.fill, "#ffffff");

  const exact = single(decode(createUsageImage(usageView([row("m", "m", 100, 14000, 99.9)]))), "data-row-value", 0);
  assert.equal(exact.text, "14000");
});

test("puts every value on its panel's baseline and every label and share on its own line", () => {
  const svg = decode(createUsageImage(usageView(THREE_ROWS)));
  assert.deepEqual(
    byHook(svg, "data-row-value").map((value) => value.attributes.y),
    ["75", "122", "169"],
  );
  assert.deepEqual(
    byHook(svg, "data-row-label").map((label) => label.attributes.y),
    ["52", "99", "146"],
  );
  assert.deepEqual(
    byHook(svg, "data-row-percent").map((percent) => percent.attributes.y),
    ["52", "99", "146"],
  );
  assert.deepEqual(
    byHook(svg, "data-row-percent").map((percent) => percent.attributes.x),
    [String(ROW_VALUE_X), String(ROW_VALUE_X), String(ROW_VALUE_X)],
  );
  for (const value of byHook(svg, "data-row-value")) {
    assert.equal(value.attributes["font-size"], String(ROW_VALUE_SIZE));
  }
  for (const label of byHook(svg, "data-row-label")) {
    assert.equal(label.attributes["text-anchor"], "start");
  }
  for (const percent of byHook(svg, "data-row-percent")) {
    assert.equal(percent.attributes["font-size"], String(ROW_PERCENT_SIZE));
    assert.equal(percent.attributes["text-anchor"], "end");
  }
});

test("defensively fits the value inside the clearance margin", () => {
  const svg = decode(createUsageImage(usageView([row("m", "m", 8, 123456789, 8.1)])));
  const value = single(svg, "data-row-value", 0);
  const size = Number(value.attributes["font-size"]);

  assert.equal(value.text, "123456789");
  assert.ok(size < ROW_VALUE_SIZE);
  assert.ok(estimateTextWidth(value.text, size) <= VALUE_MAX_WIDTH);
});

test("draws at most three rows", () => {
  const rows = [...THREE_ROWS, row("extra", "extra", 50, 50, 50)];
  const svg = decode(createUsageImage(usageView(rows)));
  assert.equal(byHook(svg, "data-row-label", 3).length, 0);
  assert.equal(byHook(svg, "data-row-bar-track", 2).length, 1);
  assert.equal(byHook(svg, "data-row-value", 2).length, 1);
});

test("renders the footer only when it is a non-empty string", () => {
  const footer = single(
    decode(createUsageImage(usageView(THREE_ROWS, { footer: "RESET DEC 12 - 9808" }))),
    "data-footer",
  );
  assert.equal(footer.text, "RESET DEC 12 - 9808");
  assert.equal(footer.attributes.x, "98");
  assert.equal(footer.attributes.y, "188");
  assert.equal(footer.attributes["font-size"], "15");
  assert.equal(footer.attributes.fill, "#8b949e");
  assert.equal(footer.attributes["text-anchor"], "middle");

  for (const footerValue of ["", undefined, null, 42]) {
    const svg = decode(createUsageImage(usageView(THREE_ROWS, { footer: footerValue })));
    assert.equal(svg.includes("data-footer"), false);
  }
});

test("renders the message only when there are no rows", () => {
  const message = single(
    decode(createUsageImage({ state: 3, header: "", rows: [], message: "NO QUOTA", footer: "" })),
    "data-message",
  );
  assert.equal(message.text, "NO QUOTA");
  assert.equal(message.attributes.x, "98");
  assert.equal(message.attributes.y, "101");
  assert.equal(message.attributes.fill, "#f0a0a8");
  assert.equal(message.attributes["text-anchor"], "middle");
  assert.ok(Number(message.attributes["font-size"]) <= 34);
  assert.ok(estimateTextWidth(message.text, Number(message.attributes["font-size"])) <= TEXT_MAX_WIDTH);

  const short = single(
    decode(createUsageImage({ state: 3, header: "", rows: [], message: "NO", footer: "" })),
    "data-message",
  );
  assert.equal(short.attributes["font-size"], "34");

  const withRows = decode(createUsageImage(usageView(THREE_ROWS, { message: "NO QUOTA" })));
  assert.equal(withRows.includes("data-message"), false);
  assert.equal(
    decode(createUsageImage({ state: 3, header: "", rows: [], message: "", footer: "" })).includes("data-message"),
    false,
  );
});

test("auto-fits a label that cannot fit the budget left by the share text", () => {
  const svg = decode(createUsageImage(usageView([row("glm5.3-flash", "glm5.3-flash-ultra-long-name", 100, 100, 100)])));
  const label = single(svg, "data-row-label", 0);
  const size = Number(label.attributes["font-size"]);
  const budget = TEXT_MAX_WIDTH - estimateTextWidth("100%", ROW_PERCENT_SIZE) - 8;

  assert.ok(size < ROW_LABEL_SIZE);
  assert.ok(estimateTextWidth(label.text, size) <= budget);
});

test("shrinks the label only when the share text leaves too little room", () => {
  // Decision 30: with a 63% percentage text the budget is 123.982px and
  // `deepseek pro` renders at 19.23px instead of its design 20px. The digits
  // share the same advance, so any two-digit figure leaves the same budget.
  const svg = decode(
    createUsageImage(usageView([row("deepseek-v4-pro", "deepseek pro", 63, 2647.2, 63.14584227851725)])),
  );
  const label = single(svg, "data-row-label", 0);
  const percent = single(svg, "data-row-percent", 0);
  const budget = TEXT_MAX_WIDTH - estimateTextWidth("63%", ROW_PERCENT_SIZE) - 8;

  assert.ok(Math.abs(budget - 123.982) < 1e-9);
  assert.ok(Math.abs(Number(percent.attributes["font-size"]) - ROW_PERCENT_SIZE) < 1e-9);
  assert.ok(Math.abs(Number(label.attributes["font-size"]) - 19.23) < 1e-9);
  assert.ok(estimateTextWidth(label.text, Number(label.attributes["font-size"])) <= budget);

  // The 100% worst case still leaves the widest frozen label drawable.
  const worst = fitFontSize(
    "deepseek pro",
    ROW_LABEL_SIZE,
    TEXT_MAX_WIDTH - estimateTextWidth("100%", ROW_PERCENT_SIZE) - 8,
  );
  assert.ok(worst < ROW_LABEL_SIZE);
  assert.ok(estimateTextWidth("deepseek pro", worst) <= TEXT_MAX_WIDTH - estimateTextWidth("100%", ROW_PERCENT_SIZE) - 8);
});

test("gives the label the full safe width when the row carries no share", () => {
  const svg = decode(createUsageImage(usageView([row("id", "deepseek pro", undefined, 8, undefined)])));
  assert.equal(byHook(svg, "data-row-percent", 0).length, 0);
  assert.equal(single(svg, "data-row-label", 0).attributes["font-size"], String(ROW_LABEL_SIZE));
});

test("never shrinks a frozen model label now that the label owns its line", () => {
  const labels = Object.values(MODEL_LABELS);
  const widest = labels.reduce((left, right) =>
    estimateTextWidth(right, ROW_LABEL_SIZE) > estimateTextWidth(left, ROW_LABEL_SIZE) ? right : left);

  assert.equal(widest, "deepseek pro");
  assert.ok(Math.abs(estimateTextWidth(widest, ROW_LABEL_SIZE) - 128.94) < 1e-9);
  assert.ok(estimateTextWidth(widest, ROW_LABEL_SIZE) <= TEXT_MAX_WIDTH);

  for (const label of labels) {
    const svg = decode(createUsageImage(usageView([row("id", label, 0, 8, 0.19)])));
    const rendered = single(svg, "data-row-label", 0);
    assert.equal(rendered.attributes["font-size"], String(ROW_LABEL_SIZE), `${label} was shrunk`);
    assert.equal(rendered.text, label);
  }
});

test("escapes XML-sensitive text in the header, label, message and footer", () => {
  const svg = decode(
    createUsageImage({
      state: 3,
      header: "",
      rows: [],
      message: `<TOKEN>&"'`,
      footer: `A&B<C>"D"'E'`,
    }),
  );
  assert.equal(svg.includes("<TOKEN>"), false);
  assert.equal(single(svg, "data-message").text, "&lt;TOKEN&gt;&amp;&quot;&apos;");
  assert.equal(single(svg, "data-footer").text, "A&amp;B&lt;C&gt;&quot;D&quot;&apos;E&apos;");

  const indented = decode(
    createUsageImage({
      state: 1,
      header: `NaN<&>"'`,
      rows: [row("m", `glm<5>&"'`, 50, 50, 50)],
      message: null,
      footer: "",
    }),
  );
  assert.equal(single(indented, "data-header").text, "NaN&lt;&amp;&gt;&quot;&apos;");
  assert.equal(single(indented, "data-row-label", 0).text, "glm&lt;5&gt;&amp;&quot;&apos;");
});

test("escapes every character the frozen helper escapes", () => {
  assert.equal(escapeXml(`<>&"'`), "&lt;&gt;&amp;&quot;&apos;");
  assert.equal(escapeXml(42), "42");
});

test("never throws for a malformed view", () => {
  const views = [
    { state: 1, rows: "glm5.3" },
    { state: 1, header: 42, rows: [null, 42, "glm5.3", {}, THREE_ROWS[0]] },
    { state: 1, rows: THREE_ROWS, footer: 42, message: 42 },
    { state: 3, rows: [], message: null, footer: undefined },
    { state: 1, rows: [{ label: {}, credits: {}, percent: {}, planPercent: {} }] },
  ];
  for (const view of views) {
    let image;
    assert.doesNotThrow(() => {
      image = createUsageImage(view);
    });
    assert.ok(image === null || image.startsWith(DATA_URI_PREFIX));
  }
});

test("keeps the fitted font size inside the safe text width", () => {
  assert.equal(fitFontSize("8", 15), 15);
  assert.equal(fitFontSize("NaN - 30%", HEADER_SIZE), HEADER_SIZE);
  assert.equal(estimateTextWidth("", 20), 0);
  const fitted = fitFontSize("glm5.3-flash-ultra-long-name", ROW_LABEL_SIZE, 100);
  assert.ok(fitted < ROW_LABEL_SIZE);
  assert.ok(estimateTextWidth("glm5.3-flash-ultra-long-name", fitted) <= 100);
});

test("renders well-formed xml for every view shape the host parses", () => {
  const views = [
    usageView(THREE_ROWS),
    usageView(THREE_ROWS, { state: 2 }),
    { state: 3, header: "", rows: [], message: "NO QUOTA", footer: "" },
    usageView(THREE_ROWS, { footer: "RESET DEC 12 - 9808" }),
    usageView([row("unknown", "glm5.3", 8, 8, null)]),
    usageView([row("clipped", "deepseek pro", 100, 14000, 140.6)]),
    usageView([row("escaped", `a&b<c>"d"`, 8, 8, 8.1)], { footer: `RESET <A&B>` }),
    usageView(THREE_ROWS, { header: "" }),
  ];
  for (const view of views) {
    assert.doesNotThrow(() => assertWellFormedSvg(decode(createUsageImage(view))));
  }
});

test("rejects a valueless attribute", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="key-shape"/></defs>'
    + '<text data-header x="98" y="26" fill="#8b949e">USED</text></svg>';
  assert.throws(() => assertWellFormedSvg(svg), /attribute " data-header [\s\S]*of <text> is not name="value"/);
});

test("rejects an unclosed tag, a mismatched closing tag and an underflow", () => {
  assert.throws(
    () => assertWellFormedSvg('<svg xmlns="http://www.w3.org/2000/svg"><g clip-path="url(#key-shape)"/>'),
    /unclosed <svg>/,
  );
  assert.throws(
    () => assertWellFormedSvg('<svg xmlns="http://www.w3.org/2000/svg"><g clip-path="url(#key-shape)"></svg>'),
    /closing <\/svg> does not match <g>/,
  );
  assert.throws(
    () => assertWellFormedSvg('</svg><svg xmlns="http://www.w3.org/2000/svg"/>'),
    /closing <\/svg> without an open tag/,
  );
});

test("rejects an unescaped raw & and an unescaped raw < in text", () => {
  assert.throws(
    () => assertWellFormedSvg('<svg xmlns="http://www.w3.org/2000/svg"><text>A&B</text></svg>'),
    /unescaped & at offset/,
  );
  assert.throws(
    () => assertWellFormedSvg('<svg xmlns="http://www.w3.org/2000/svg"><text>a < b</text></svg>'),
    /malformed opening tag < b<\/text>/,
  );
  assert.throws(
    () => assertWellFormedSvg('<svg xmlns="http://www.w3.org/2000/svg"><text><TOKEN></text></svg>'),
    /closing <\/text> does not match <TOKEN>/,
  );
  assert.doesNotThrow(() =>
    assertWellFormedSvg('<svg xmlns="http://www.w3.org/2000/svg"><text>&amp;&lt;&gt;&quot;&apos;</text></svg>'));
});

module.exports = { assertWellFormedSvg, decode, elements };
