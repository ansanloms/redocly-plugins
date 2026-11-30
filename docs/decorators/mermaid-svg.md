# mermaid-svg

description の中の ` ```mermaid ` フェンスを、build 時に SVG へ置き換える。

Redoc は mermaid を描画しないので、`build-docs` の出力に図を載せるには、図を SVG にして HTML へ埋め込む必要がある。この decorator は [pele](https://www.npmjs.com/package/pele) で mermaid を SVG に変換し、ブラウザ側のスクリプトなしで図を表示する。

## 詳細

oas3 の description を持つノード (Info・Tag・ExternalDocs・Server・ServerVariable・PathItem・Operation・Parameter・RequestBody・Response・Header・Example・Link・Schema・SecurityScheme) を訪問し、description の文字列の中の mermaid フェンスを置き換える。`$ref` で取り込んだ md の description は、展開された後の文字列を対象にするので、`leave` で処理する。

### 置き換えるもの

description を CommonMark として解析 ([mdast-util-from-markdown](https://www.npmjs.com/package/mdast-util-from-markdown)) し、info string の最初の語が `mermaid` のフェンス付きコードブロック (バッククォート 3 個以上、または `~` 3 個以上) を置き換える。

- 引用 (`>`) やリスト項目の中、入れ子のリストの中の図も変換する。
- 置換結果は `<div class="mermaid-svg">` の中の、ダークモード用の `<style>` と 1 行の SVG。Redoc の markdown が HTML ブロックとして扱い、ラベルに markdown の処理が掛からない。
- 図ごとに SVG の `idPrefix` を `mermaid-1`、`mermaid-2` のように、図ごとに一意の番号 (`mermaid-N`) で振る。変換に失敗した図も番号を消費するので、連番とは限らない。
- 閉じられていないフェンスは、CommonMark のとおり文書の終わりまで 1 つのコードブロックとして扱う。図として不正なら、構文エラーと同じく原文を残して警告する。

### 置き換えないもの

- mermaid 以外のフェンス。その中に ` ```mermaid ` の行があっても触らない。
- インラインコード。
- インデント付きコードブロック (最上位で先頭の空白が 4 字以上のもの)。警告も出さない。

description は CommonMark として解析するが、Redoc は Markdoc 系のパーサで解釈するので、境界ケースでは解釈がずれうる。

## 注意

- 図の直後には空行を置く。置かないと、次の行が HTML ブロックに含まれ、その段落の markdown (強調・リンク等) が効かない。
- 見た目は mermaid 本体と異なる。pele 独自のレイアウトで描画する。
- 図全体の背景は塗らず透明で、ページの背景に乗る。ただし矢印のラベルの下地は `--pele-bg` で塗るので、`--pele-bg` はページの背景色に揃える。同梱の `<style>` は、ダークでは Redoc の `--bg-color` を使う。
- 色は CSS 変数 `--pele-*` (`--pele-bg`・`--pele-fg`・`--pele-line`・`--pele-surface`・`--pele-border`・`--pele-accent` 等) で決まり、未指定なら明色用の既定の色になる。そのため `<style>` を同梱し、Redoc のダークモード (`.redoc` 要素の `dark` class) では `.dark .mermaid-svg` で暗色の値に切り替える。値は [pele のテーマ](https://pele.run/theming) のダークの例。
- 値を変えたい場合は、利用側の CSS で `--pele-*` を上書きする。同梱の `<style>` は description の本文中にあり、`<head>` 等の先にある規則は、同じ詳細度だと後に来る同梱の `<style>` に負ける。そのため `.redoc.dark .mermaid-svg` (ライトは `.redoc .mermaid-svg`) のように詳細度を上げた selector を使う。
- pele の文書どおり `.pele` (svg 自身) に `--pele-*` を設定した場合は、明暗どちらでもそちらが優先され、同梱のダークの値も効かなくなる。
- `idPrefix` が効くのは title・グラデーション・`<desc>` (`aria-describedby` の `<prefix>-desc`) の id だけで、ノードの id には効かない。同じ id が図の間で重複しうる。
- 図の番号は bundle の中で description ごとに振る。複数の operation から参照される component (Schema・Response 等) の description にある図は、Redoc がそれぞれの使用箇所に描画するので、同じ `idPrefix` の id が 1 ページ内で重複しうる。build 時には直せない既知の制約である。
- `redocly build-docs` で React の `Invalid DOM property 'viewbox'` という警告が出るが、出力には影響しない。

### 構文エラー

pele が変換に失敗した図 (構文エラー・未対応の図・制限超過) は置換せず、原文のフェンスを残す。stderr に、ノードの位置・code・message を図ごとに 1 件出す。build は止めない。

```text
mermaid-svg: 図を SVG に変換できません (位置: /path/to/openapi.yaml#/info、code: syntax)。<pele の message>
```

位置は、description を持つ YAML のノードの pointer を指す (`#/info`・`#/tags/0` 等)。md を `$ref` している場合も、md のファイル名は出ない。そのノードの `$ref` 先の md を確認する。

`PeleError` 以外の例外は握りつぶさず、そのまま投げる。

## オプション

オプションは無い。

## 有効にする

decorator は bundle にも掛かる。ルートの `redocly.yaml` で有効にすると、bundle した文書にも SVG が入る。`build-docs` だけで使うため、docs 専用の設定ファイルを置く。

`redocly.docs.yaml`:

```yaml
extends:
  - ./redocly.yaml
decorators:
  ansanloms/mermaid-svg: on
```

```sh
redocly build-docs ./api.yaml --config ./redocly.docs.yaml
```

`extends` は `apis` を継承しないので、`apis` を継承しない旨の警告が 1 件出る。`api.yaml` を引数で渡しているので、動作には影響しない。

`plugins:` は `extends` 先の `redocly.yaml` で `"@ansanloms/redocly-plugins"` を読み込んでいる前提。

## 使わない場合

`build-docs` の出力に mermaid の図を載せない場合は、この decorator を有効にしない。

## リソース

- [decorator の実装](../../decorators/mermaid-svg.ts)
- [テスト](../../decorators/mermaid-svg.test.ts)
