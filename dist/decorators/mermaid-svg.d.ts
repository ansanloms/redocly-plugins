import type { Oas3Decorator } from "@redocly/openapi-core";
/**
 * description の中の ```mermaid フェンスを、build 時に pele で SVG に置き換える。
 *
 * - `$ref` した md の description は、`enter` では `{ $ref }` で `leave` で文字列に展開済みなので `leave` で処理する。
 * - 変換に失敗した図 (`PeleError`) は置換せず原文を残し、stderr に報告する。build は止めない。
 * - `idPrefix` は 1 回の bundle の中の通し番号で、図ごとに一意にする。
 */
export declare const MermaidSvg: Oas3Decorator;
