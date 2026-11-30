import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bundleFromString, createConfig } from "@redocly/openapi-core";
import { fromMarkdown } from "mdast-util-from-markdown";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const base = join(root, "test/fixtures/mermaid-svg");

const FLOW = "```mermaid\nflowchart LR\n  A --> B\n```";
const BROKEN = "```mermaid\nfoo bar\n```";

const bundleDoc = async (source: string) => {
  const config = await createConfig({
    plugins: [join(root, "index.ts")],
    decorators: { "ansanloms/mermaid-svg": "on" },
  });
  const { bundle } = await bundleFromString({
    source,
    absoluteRef: join(base, "root.yaml"),
    config,
  });
  return bundle.parsed as any;
};

/** info.description だけを持つ文書を bundle し、decorate 後の description を返す。 */
const decorate = async (description: string): Promise<string> => {
  const doc = await bundleDoc(
    `openapi: 3.1.0\ninfo: { title: t, version: "1" }\npaths: {}\n`.replace(
      "info: {",
      `info: { description: ${JSON.stringify(description)},`,
    ),
  );
  return doc.info.description;
};

/** stderr への書き込みを集めながら fn を実行する。 */
const captureStderr = async <T>(fn: () => Promise<T>): Promise<{ result: T; stderr: string }> => {
  const original = process.stderr.write;
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { result: await fn(), stderr };
  } finally {
    process.stderr.write = original;
  }
};

test("mermaid フェンスを、div に入れた 1 行の svg で置き換える", async () => {
  const out = await decorate(`前\n\n${FLOW}\n\n後`);
  const m =
    /^前\n\n<div class="mermaid-svg"><style>[^<]*<\/style>(<svg[^\n]*<\/svg>)<\/div>\n\n後$/.exec(
      out,
    );
  assert.notEqual(m, null, out);
  assert.ok(!m![1]!.includes("\n"));
  assert.ok(!out.includes("```"));
});

test("置換結果にダークモード用の style を同梱する", async () => {
  const out = await decorate(`前\n\n${FLOW}\n\n後`);
  const m = /<div class="mermaid-svg"><style>([^<]*)<\/style><svg/.exec(out);
  assert.notEqual(m, null, out);
  assert.ok(m![1]!.includes(".dark .mermaid-svg{"), m![1]);
  assert.ok(m![1]!.includes("--pele-fg:#cecdc3"), m![1]);
  assert.ok(m![1]!.includes("--pele-bg:var(--bg-color,#100f0f)"), m![1]);
});

test("mermaid 以外のフェンスは、中に mermaid フェンスの行があっても残る", async () => {
  const text = "````md\n```mermaid\nflowchart LR\n  A --> B\n```\n````";
  assert.equal(await decorate(text), text);
  const other = "```js\nconst a = 1;\n```";
  assert.equal(await decorate(other), other);
});

test("インラインコードは置換しない", async () => {
  const text = "`` ```mermaid `` と ```mermaid flowchart``` はそのまま";
  assert.equal(await decorate(text), text);
});

test("~~~ フェンスと先頭空白 3 個までのフェンスを置換する", async () => {
  const tilde = await decorate("~~~mermaid\nflowchart LR\n  A --> B\n~~~");
  assert.match(tilde, /<div class="mermaid-svg"><style>[^<]*<\/style><svg/);
  const indented = await decorate("   ```mermaid\nflowchart LR\n  A --> B\n   ```");
  assert.match(indented, /<div class="mermaid-svg"><style>[^<]*<\/style><svg/);
  const tooMuch = "    ```mermaid\n    flowchart LR\n    ```";
  assert.equal(await decorate(tooMuch), tooMuch);
});

test("閉じられていないフェンスは文書末尾まで 1 つのコードブロックとして扱い、図として不正なら原文を残して警告する", async () => {
  const text = "```mermaid\nfoo bar\n";
  const { result, stderr } = await captureStderr(() => decorate(text));
  assert.equal(result, text);
  assert.match(stderr, /^mermaid-svg: /);
  assert.match(stderr, /root\.yaml#\/info/);
});

test("複数の図は title の id が図ごとに異なる", async () => {
  const titled = "```mermaid\nflowchart LR\n  accTitle: T\n  A --> B\n```";
  const out = await decorate(`${titled}\n\n${titled}`);
  const ids = [...out.matchAll(/id="(mermaid-\d+-title)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["mermaid-1-title", "mermaid-2-title"]);
});

test("構文エラーは原文を残し、位置と code と message を stderr に出す。他の図は置換する", async () => {
  const { result, stderr } = await captureStderr(() => decorate(`${BROKEN}\n\n${FLOW}`));
  assert.ok(result.startsWith(BROKEN), result);
  assert.equal(result.match(/<div class="mermaid-svg">/g)?.length, 1);
  assert.match(stderr, /^mermaid-svg: /);
  assert.match(stderr, /root\.yaml#\/info/);
  assert.match(stderr, /code: (syntax|unsupported-diagram)/);
  assert.equal(stderr.trim().split("\n").length, 1);
});

test("$ref した md の description も置換する", async () => {
  const doc = await bundleDoc(
    `openapi: 3.1.0\ninfo: { title: t, version: "1", description: { $ref: ./desc.md } }\npaths: {}\n`,
  );
  assert.match(
    doc.info.description,
    /^外部 md の説明。\n\n<div class="mermaid-svg"><style>[^<]*<\/style><svg/,
  );
  assert.ok(!doc.info.description.includes("```"));
});

test("Operation・Schema・Parameter・Response・Tag の description も置換する", async () => {
  const d = JSON.stringify(FLOW);
  const doc = await bundleDoc(`openapi: 3.1.0
info: { title: t, version: "1" }
tags:
  - { name: a, description: ${d} }
paths:
  /x:
    get:
      description: ${d}
      parameters:
        - { name: q, in: query, description: ${d}, schema: { type: string } }
      responses:
        "200":
          description: ${d}
          content:
            application/json:
              schema: { type: object, description: ${d} }
`);
  const get = doc.paths["/x"].get;
  const found = [
    doc.tags[0].description,
    get.description,
    get.parameters[0].description,
    get.responses["200"].description,
    get.responses["200"].content["application/json"].schema.description,
  ];
  for (const text of found) {
    assert.match(text, /<div class="mermaid-svg"><style>[^<]*<\/style><svg/);
    assert.ok(!text.includes("```"));
  }
});

test("description が文字列でなければ何もしない", async () => {
  const doc = await bundleDoc(
    `openapi: 3.1.0\ninfo: { title: t, version: "1" }\npaths:\n  /x:\n    get:\n      responses:\n        "200": { description: ok }\n`,
  );
  assert.equal(doc.info.description, undefined);
});

test("OAS 3.1 の $ref と並んだ description も置換する", async () => {
  const d = JSON.stringify(FLOW);
  const doc = await bundleDoc(`openapi: 3.1.0
info: { title: t, version: "1" }
paths:
  /x:
    get:
      parameters:
        - { $ref: "#/components/parameters/P", description: ${d} }
      responses:
        "200": { $ref: "#/components/responses/R", description: ${d} }
components:
  parameters:
    P: { name: q, in: query, schema: { type: string } }
  responses:
    R: { description: ok }
  schemas:
    S:
      type: object
      properties:
        a: { $ref: "#/components/schemas/T", description: ${d} }
    T: { type: string }
`);
  const get = doc.paths["/x"].get;
  const found = [
    get.parameters[0].description,
    get.responses["200"].description,
    doc.components.schemas.S.properties.a.description,
  ];
  for (const text of found) {
    assert.match(text, /<div class="mermaid-svg"><style>[^<]*<\/style><svg/);
    assert.ok(!text.includes("```"));
  }
});

test("リスト項目内のフェンスは、div 行が先頭の空白を保ち、後続の段落は項目に留まる", async () => {
  const bullet = await decorate(
    "- item\n\n  ```mermaid\n  flowchart LR\n    A --> B\n  ```\n\n  more text\n- item2",
  );
  assert.match(
    bullet,
    /^- item\n\n {2}<div class="mermaid-svg"><style>[^<]*<\/style><svg[^\n]*<\/svg><\/div>\n\n {2}more text\n- item2$/,
  );
  const ordered = await decorate(
    "1. item\n\n   ```mermaid\n   flowchart LR\n     A --> B\n   ```\n\n   more\n2. item2",
  );
  assert.match(
    ordered,
    /^1\. item\n\n {3}<div class="mermaid-svg"><style>[^<]*<\/style><svg[^\n]*<\/svg><\/div>\n\n {3}more\n2\. item2$/,
  );
});

test("引用内のフェンスは置換され、後続の段落も引用に留まる", async () => {
  const out = await decorate("> ```mermaid\n> flowchart LR\n>   A --> B\n> ```\n>\n> after\n\n外");
  assert.ok(!out.includes("```"), out);
  const tree = fromMarkdown(out);
  assert.equal(tree.children.length, 2, out);
  const quote = tree.children[0]!;
  assert.equal(quote.type, "blockquote");
  const kids = (quote as any).children;
  assert.deepEqual(
    kids.map((n: any) => n.type),
    ["html", "paragraph"],
    out,
  );
  assert.match(kids[0].value, /^<div class="mermaid-svg"><style>[^<]*<\/style><svg/);
  assert.equal(kids[1].children[0].value, "after");
});

test("閉じフェンスの直後に空行が無いと、次の行は div と同じ html ノードに含まれる (既知の制約)", async () => {
  const out = await decorate("```mermaid\nflowchart LR\n  A --> B\n```\nafter");
  const tree = fromMarkdown(out);
  assert.equal(tree.children.length, 1, out);
  assert.equal(tree.children[0]!.type, "html");
  assert.match((tree.children[0] as any).value, /<\/div>\nafter$/);
});

test("4 字以上の入れ子リスト内のフェンスは置換され、後続の段落も同じ項目に留まる", async () => {
  const out = await decorate(
    "1. a\n   - b\n\n     ```mermaid\n     flowchart LR\n       A --> B\n     ```\n\n     after\n\n外",
  );
  assert.ok(!out.includes("```"), out);
  const tree = fromMarkdown(out);
  const outer = (tree.children[0] as any).children[0];
  const inner = outer.children.find((n: any) => n.type === "list").children[0];
  assert.deepEqual(
    inner.children.map((n: any) => n.type),
    ["paragraph", "html", "paragraph"],
    out,
  );
  assert.match(inner.children[1].value, /^<div class="mermaid-svg"><style>[^<]*<\/style><svg/);
  assert.equal(inner.children[2].children[0].value, "after");
  assert.equal(tree.children[1]!.type, "paragraph");
});

test("CRLF の description は行末の \\r を除いて変換し、置換後も CRLF で揃える", async () => {
  const out = await decorate("前\r\n\r\n```mermaid\r\nflowchart LR\r\n  A --> B\r\n```\r\n\r\n後");
  assert.match(out, /<div class="mermaid-svg"><style>[^<]*<\/style><svg/);
  assert.ok(!out.includes("```"));
  assert.ok(!/[^\r]\n/.test(out), JSON.stringify(out));
  assert.ok(!/\r(?!\n)/.test(out), JSON.stringify(out));
  assert.ok(!/<svg[^>]*>[^]*\r[^]*<\/svg>/.test(out));
  assert.match(out, /<\/div>\r\n\r\n後$/);
});

test("最上位で 4 字インデントしたフェンスはインデント付きコードブロックなので、置換も警告もしない", async () => {
  const text = "    ```mermaid\n    flowchart LR\n    ```";
  const { result, stderr } = await captureStderr(() => decorate(text));
  assert.equal(result, text);
  assert.equal(stderr, "");
});

test("mermaid 以外のフェンスの中の mermaid 行は警告しない", async () => {
  const text = "```md\n    ```mermaid\n> ```mermaid\n```";
  const { result, stderr } = await captureStderr(() => decorate(text));
  assert.equal(result, text);
  assert.equal(stderr, "");
});

test("OAS 3.1 の $ref と並んだ description の変換失敗は、原文を残して位置付きで警告する", async () => {
  const d = JSON.stringify(BROKEN);
  const { result, stderr } = await captureStderr(() =>
    bundleDoc(`openapi: 3.1.0
info: { title: t, version: "1" }
paths:
  /x:
    get:
      parameters:
        - { $ref: "#/components/parameters/P", description: ${d} }
      responses:
        "200": { description: ok }
components:
  parameters:
    P: { name: q, in: query, schema: { type: string } }
`),
  );
  assert.equal(result.paths["/x"].get.parameters[0].description, BROKEN);
  assert.match(stderr, /^mermaid-svg: /);
  assert.match(stderr, /root\.yaml#\/paths/);
  assert.match(stderr, /code: (syntax|unsupported-diagram)/);
});

test("$ref しか持たないノードでは何も起きない", async () => {
  const { result, stderr } = await captureStderr(() =>
    bundleDoc(`openapi: 3.1.0
info: { title: t, version: "1" }
paths:
  /x:
    get:
      parameters:
        - { $ref: "#/components/parameters/P" }
      responses:
        "200": { description: ok }
components:
  parameters:
    P: { name: q, in: query, schema: { type: string } }
`),
  );
  assert.equal(result.paths["/x"].get.parameters[0].description, undefined);
  assert.equal(stderr, "");
});

test("最上位の先頭空白 1〜3 字のフェンスは置換され、div 行がその空白を保つ", async () => {
  for (const n of [1, 2, 3]) {
    const sp = " ".repeat(n);
    const out = await decorate(
      `前\n\n${sp}\`\`\`mermaid\nflowchart LR\n  A --> B\n${sp}\`\`\`\n\n後`,
    );
    assert.match(
      out,
      new RegExp(
        `^前\\n\\n {${n}}<div class="mermaid-svg"><style>[^<]*<\/style><svg[^\\n]*</svg></div>\\n\\n後$`,
      ),
      out,
    );
  }
});

test("accDescr の複数行は <desc> の中で語が連結しない", async () => {
  const out = await decorate(
    "```mermaid\nflowchart LR\n  accDescr {\n    line one\n    line two\n  }\n  A --> B\n```",
  );
  assert.ok(out.includes("<desc"), `<desc が出力に無い: ${out}`);
  const m = /<desc[^>]*>([^]*?)<\/desc>/.exec(out);
  assert.notEqual(m, null, out);
  assert.ok(!m![1]!.includes("oneline"), m![1]);
  assert.match(m![1]!, /line one\s+line two/);
  const svg = /<svg[^]*<\/svg>/.exec(out);
  assert.notEqual(svg, null, out);
  assert.ok(!/[\r\n]/.test(svg![0]), "SVG 部分に改行が残っている");
  const describedBy = /aria-describedby="([^"]+)"/.exec(out);
  assert.notEqual(describedBy, null, out);
  assert.match(describedBy![1]!, /^mermaid-\d+-desc$/);
  assert.ok(out.includes(`<desc id="${describedBy![1]}"`), out);
});

test("BOM 付きの description は BOM を先頭に残し、図の範囲だけを置き換える", async () => {
  const out = await decorate(`\uFEFF前\n\n${FLOW}\n\n後`);
  assert.match(
    out,
    /^\uFEFF前\n\n<div class="mermaid-svg"><style>[^<]*<\/style><svg[^\n]*<\/svg><\/div>\n\n後$/,
    out,
  );
  assert.ok(!out.includes("```"));
});

test("BOM 付きの md を $ref した description も、BOM を残して図だけを置き換える", async () => {
  const fixture = readFileSync(join(root, "test/fixtures/mermaid-svg/desc-bom.md"), "utf8");
  assert.ok(
    fixture.startsWith("\uFEFF"),
    "fixture の BOM が失われた (desc-bom.md の先頭が U+FEFF ではない)",
  );
  const doc = await bundleDoc(
    `openapi: 3.1.0\ninfo: { title: t, version: "1", description: { $ref: ./desc-bom.md } }\npaths: {}\n`,
  );
  assert.match(
    doc.info.description,
    /^\uFEFF外部 BOM md。\n\n<div class="mermaid-svg"><style>[^<]*<\/style><svg[^\n]*<\/svg><\/div>\n\n後。\n$/,
    doc.info.description,
  );
});
