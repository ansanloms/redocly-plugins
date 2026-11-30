import type { Oas3Decorator } from "@redocly/openapi-core";
import { fromMarkdown } from "mdast-util-from-markdown";
import { PeleError, render } from "pele";

type Context = {
  location: { pointer?: string; source: { absoluteRef: string } };
};

type MdNode = {
  type: string;
  lang?: string | null;
  value?: string;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

/**
 * ダークモード用の配色。pele の SVG は背景を塗らず、色を `var(--pele-*, 明色の既定値)` で決める。
 * Redoc はダークモードのとき `.redoc` 要素に `dark` class を付けるので、そこで `--pele-*` を暗色に切り替える。
 * 値の出典: https://pele.run/theming のダークの例。
 * `--pele-bg` は矢印のラベルの下地になるので、Redoc のページ背景の変数 `--bg-color` に合わせ、無ければ pele の例の値にする。
 */
const DARK_CSS =
  ".dark .mermaid-svg{--pele-bg:var(--bg-color,#100f0f);--pele-fg:#cecdc3;--pele-muted:#878580;--pele-line:#cecdc3;--pele-surface:#1c1b1a;--pele-surface-alt:#282726;--pele-border:#403e3c;--pele-accent:#4385be;--pele-critical:#d14d41}";

type Fence = { start: number; end: number; value: string };

/** mdast の木を辿り、`mermaid` の info string を持つ code ノードを文書順に集める。 */
const collectFences = (node: MdNode, out: Fence[]): void => {
  if (node.type === "code") {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.lang === "mermaid" && start !== undefined && end !== undefined) {
      out.push({ start, end, value: node.value ?? "" });
    }
    return;
  }
  for (const child of node.children ?? []) {
    collectFences(child, out);
  }
};

/**
 * description を CommonMark として解析し、mermaid のフェンス付きコードブロックを `convert` の結果で置き換える。
 * `convert` が null を返した図は置換しない。
 */
const replaceFences = (text: string, convert: (source: string) => string | null): string => {
  // micromark は BOM を offset に数えないので、BOM を外して解析・差し替えし、結果の先頭に戻す。
  if (text.startsWith("\uFEFF")) {
    return `\uFEFF${replaceFences(text.slice(1), convert)}`;
  }
  const fences: Fence[] = [];
  collectFences(fromMarkdown(text) as MdNode, fences);
  // 通し番号が文書順になるよう、変換は前から行い、差し替えだけ後ろから行う。
  const converted = fences.map((fence) => ({
    ...fence,
    svg: convert(fence.value.replace(/\r/g, "")),
  }));
  let out = text;
  // 後ろのノードから差し替え、前のノードの offset をずらさない。
  for (const { start, end, svg } of converted.reverse()) {
    if (svg === null) {
      continue;
    }
    out = `${out.slice(0, start)}<div class="mermaid-svg"><style>${DARK_CSS}</style>${svg}</div>${out.slice(end)}`;
  }
  return out;
};

/**
 * description の中の ```mermaid フェンスを、build 時に pele で SVG に置き換える。
 *
 * - `$ref` した md の description は、`enter` では `{ $ref }` で `leave` で文字列に展開済みなので `leave` で処理する。
 * - 変換に失敗した図 (`PeleError`) は置換せず原文を残し、stderr に報告する。build は止めない。
 * - `idPrefix` は 1 回の bundle の中の通し番号で、図ごとに一意にする。
 */
export const MermaidSvg: Oas3Decorator = () => {
  let count = 0;

  const visitor = {
    leave(node: { description?: unknown }, ctx: Context) {
      replaceDescription(node, ctx);
    },
  };

  function replaceDescription(target: object, ctx: Context) {
    const node = target as { description?: unknown };
    const description = node?.description;
    if (typeof description !== "string") {
      return;
    }
    const location = `${ctx.location.source.absoluteRef}${ctx.location.pointer ?? ""}`;
    node.description = replaceFences(description, (source) => {
      count++;
      try {
        const { svg } = render(source, { idPrefix: `mermaid-${count}` });
        return svg.replace(/\r\n|\n|\r/g, " ");
      } catch (e) {
        if (!(e instanceof PeleError)) {
          throw e;
        }
        process.stderr.write(
          `mermaid-svg: 図を SVG に変換できません (位置: ${location}、code: ${e.code})。${e.message}\n`,
        );
        return null;
      }
    });
  }

  // description を持つ OAS3 の型だけを対象にする。`any` だと Discriminator の mapping 等、
  // description という名前のキーを持つだけの map まで拾うため、型を列挙する。
  return {
    // OAS 3.1/3.2 の `{ $ref, description }` は、解決先の型の leave には解決先が渡るため、
    // $ref と並んだ description は `ref` の leave で処理する。
    ref: {
      leave(node: object, ctx: Context) {
        replaceDescription(node, ctx);
      },
    },
    Root: {
      enter() {
        count = 0;
      },
    },
    Info: visitor,
    Tag: visitor,
    ExternalDocs: visitor,
    Server: visitor,
    ServerVariable: visitor,
    PathItem: visitor,
    Operation: visitor,
    Parameter: visitor,
    RequestBody: visitor,
    Response: visitor,
    Header: visitor,
    Example: visitor,
    Link: visitor,
    Schema: visitor,
    SecurityScheme: visitor,
  };
};
