import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bundleFromString, createConfig } from "@redocly/openapi-core";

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

test("mermaid フェンスを、前後が空行の div に入れた 1 行の svg で置き換える", async () => {
  const out = await decorate(`前\n\n${FLOW}\n\n後`);
  const m = /^前\n\n\n<div class="mermaid-svg">(<svg[^\n]*<\/svg>)<\/div>\n\n\n後$/.exec(out);
  assert.notEqual(m, null, out);
  assert.ok(!m![1]!.includes("\n"));
  assert.ok(!out.includes("```"));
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
  assert.match(tilde, /<div class="mermaid-svg"><svg/);
  const indented = await decorate("   ```mermaid\nflowchart LR\n  A --> B\n   ```");
  assert.match(indented, /<div class="mermaid-svg"><svg/);
  const tooMuch = "    ```mermaid\n    flowchart LR\n    ```";
  assert.equal(await decorate(tooMuch), tooMuch);
});

test("閉じられていないフェンスは置換しない", async () => {
  const text = "```mermaid\nflowchart LR\n  A --> B\n";
  assert.equal(await decorate(text), text);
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
  assert.match(doc.info.description, /^外部 md の説明。\n\n\n<div class="mermaid-svg"><svg/);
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
    assert.match(text, /<div class="mermaid-svg"><svg/);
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
    assert.match(text, /<div class="mermaid-svg"><svg/);
    assert.ok(!text.includes("```"));
  }
});

test("リスト項目内のフェンスは、div 行が先頭の空白を保つ", async () => {
  const bullet = await decorate(
    "- item\n\n  ```mermaid\n  flowchart LR\n    A --> B\n  ```\n\n  more text\n- item2",
  );
  assert.match(
    bullet,
    /^- item\n\n\n {2}<div class="mermaid-svg"><svg[^\n]*<\/svg><\/div>\n\n\n {2}more text\n- item2$/,
  );
  const ordered = await decorate(
    "1. item\n\n   ```mermaid\n   flowchart LR\n     A --> B\n   ```\n\n   more\n2. item2",
  );
  assert.match(
    ordered,
    /^1\. item\n\n\n {3}<div class="mermaid-svg"><svg[^\n]*<\/svg><\/div>\n\n\n {3}more\n2\. item2$/,
  );
});

test("CRLF の description は行末の \\r を除いて変換し、置換後も CRLF で揃える", async () => {
  const out = await decorate("前\r\n\r\n```mermaid\r\nflowchart LR\r\n  A --> B\r\n```\r\n\r\n後");
  assert.match(out, /<div class="mermaid-svg"><svg/);
  assert.ok(!out.includes("```"));
  assert.ok(!/[^\r]\n/.test(out), JSON.stringify(out));
  assert.ok(!/\r(?!\n)/.test(out), JSON.stringify(out));
  assert.ok(!/<svg[^>]*>[^]*\r[^]*<\/svg>/.test(out));
});

test("引用ブロック内と先頭空白 4 字以上の mermaid フェンスは、原文を残して位置付きで警告する", async () => {
  const quoted = "> ```mermaid\n> flowchart LR\n>   A --> B\n> ```";
  const deep = "    ```mermaid\n    flowchart LR\n    ```";
  for (const text of [quoted, deep]) {
    const { result, stderr } = await captureStderr(() => decorate(text));
    assert.equal(result, text);
    assert.match(stderr, /^mermaid-svg: .*変換対象外/);
    assert.match(stderr, /root\.yaml#\/info/);
    assert.equal(stderr.trim().split("\n").length, 1);
  }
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
      new RegExp(`^前\\n\\n\\n {${n}}<div class="mermaid-svg"><svg[^\\n]*</svg></div>\\n\\n\\n後$`),
      out,
    );
  }
});
