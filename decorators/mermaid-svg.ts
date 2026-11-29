import type { Oas3Decorator } from "@redocly/openapi-core";
import { PeleError, render } from "pele";

const OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

type Context = {
  location: { pointer?: string; source: { absoluteRef: string } };
};

/**
 * 1 行ぶんの文字列が開始フェンスなら、フェンスの文字・個数と info string を返す。
 * バッククォートのフェンスは info string にバッククォートを含められない (インラインコードと区別するため)。
 */
const parseOpen = (line: string): { char: string; length: number; info: string } | undefined => {
  const m = OPEN.exec(line);
  if (m === null) {
    return undefined;
  }
  const fence = m[1]!;
  const info = m[2]!.trim();
  if (fence[0] === "`" && info.includes("`")) {
    return undefined;
  }
  return { char: fence[0]!, length: fence.length, info };
};

/**
 * 置換できない位置 (引用ブロック内、または先頭の空白が 4 字以上) にある mermaid の開始行かを返す。
 * 通常の置換対象 (`parseOpen` が受ける行) は含まない。
 */
const isUnsupportedMermaidOpen = (line: string): boolean => {
  const m = /^[ \t]*(?:>[ \t]?)*(`{3,}|~{3,})(.*)$/.exec(line);
  if (m === null) {
    return false;
  }
  const info = m[2]!.trim();
  if (m[1]![0] === "`" && info.includes("`")) {
    return false;
  }
  return /^mermaid(\s|$)/.test(info);
};

const isClose = (line: string, char: string, length: number): boolean => {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return m !== null && m[1]![0] === char && m[1]!.length >= length;
};

/** description の中の mermaid フェンスを、`render` の結果で置き換える。`render` が null を返した図は置換しない。 */
const replaceFences = (
  text: string,
  convert: (source: string) => string | null,
  warnUnsupported: () => void,
): string => {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const open = parseOpen(lines[i]!.replace(/\r$/, ""));
    if (open === undefined) {
      if (isUnsupportedMermaidOpen(lines[i]!.replace(/\r$/, ""))) {
        warnUnsupported();
      }
      out.push(lines[i]!);
      i++;
      continue;
    }
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (isClose(lines[j]!.replace(/\r$/, ""), open.char, open.length)) {
        end = j;
        break;
      }
    }
    // 閉じられていないフェンスは文書の終わりまで続く。置換せず、残りもそのまま残す。
    const stop = end === -1 ? lines.length : end + 1;
    const svg =
      end !== -1 && /^mermaid(\s|$)/.test(open.info)
        ? convert(
            lines
              .slice(i + 1, end)
              .map((l) => l.replace(/\r$/, ""))
              .join("\n"),
          )
        : null;
    if (svg === null) {
      out.push(...lines.slice(i, stop));
    } else {
      // 前後を空行にし、Redoc の markdown が HTML ブロックとして扱うようにする。
      // リスト項目の中のフェンスは、div 行に開始フェンス行の先頭の空白を付けて項目に留める。
      // 改行は開始フェンス行に合わせる (CRLF の文書に LF を混ぜない)。
      const indent = /^[ \t]*/.exec(lines[i]!)![0];
      const cr = lines[i]!.endsWith("\r") ? "\r" : "";
      out.push(cr, `${indent}<div class="mermaid-svg">${svg}</div>${cr}`, cr);
    }
    i = stop;
  }
  return out.join("\n");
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
    node.description = replaceFences(
      description,
      (source) => {
        count++;
        try {
          const { svg } = render(source, { idPrefix: `mermaid-${count}` });
          return svg.replace(/\r?\n/g, "");
        } catch (e) {
          if (!(e instanceof PeleError)) {
            throw e;
          }
          process.stderr.write(
            `mermaid-svg: 図を SVG に変換できません (位置: ${location}、code: ${e.code})。${e.message}\n`,
          );
          return null;
        }
      },
      () => {
        process.stderr.write(
          `mermaid-svg: この mermaid は変換対象外です (引用ブロック内、または先頭の空白が 4 字以上)。原文を残します (位置: ${location})\n`,
        );
      },
    );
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
