# mermaid-svg

description の中の ` ```mermaid ` フェンスを、build 時に SVG へ置き換える。

Redoc は mermaid を描画しないので、`build-docs` の出力に図を載せるには、図を SVG にして HTML へ埋め込む必要がある。この decorator は [pele](https://www.npmjs.com/package/pele) で mermaid を SVG に変換し、ブラウザ側のスクリプトなしで図を表示する。

## 詳細

oas3 の description を持つノード (Info・Tag・ExternalDocs・Server・ServerVariable・PathItem・Operation・Parameter・RequestBody・Response・Header・Example・Link・Schema・SecurityScheme) を訪問し、description の文字列の中の mermaid フェンスを置き換える。`$ref` で取り込んだ md の description は、展開された後の文字列を対象にするので、`leave` で処理する。

### 置き換えるもの

- 開始行は、行頭 (先頭の空白は 0〜3 個まで) のバッククォート 3 個以上、または `~` 3 個以上に続く info string で、その最初の語が `mermaid` のもの。
- 終了行は、開始行と同じ文字で、開始行以上の個数のもの。
- 置換結果は、前後を空行にした `<div class="mermaid-svg">` の中の 1 行の SVG。Redoc の markdown が HTML ブロックとして扱い、ラベルに markdown の処理が掛からない。
- 図ごとに SVG の `idPrefix` を `mermaid-1`、`mermaid-2` のように、1 回の bundle の中の通し番号で振る。

### 置き換えないもの

- mermaid 以外のフェンス。その中に ` ```mermaid ` の行があっても触らない。
- インラインコード。
- 閉じられていないフェンス。
- 引用ブロック内 (`> ` で始まる行) のフェンス。置換せず、stderr に警告を出す。
- 先頭の空白が 4 字以上のフェンス (入れ子のリスト内等)。置換せず、stderr に警告を出す。

## 注意

- 見た目は mermaid 本体と異なる。pele 独自のレイアウトで描画する。
- SVG に `<style>` は無く、色は CSS 変数 `--pele-*` (`--pele-bg`・`--pele-fg`・`--pele-line`・`--pele-surface`・`--pele-border`・`--pele-accent` 等) で変えられる。未指定なら既定の色になる。
- `idPrefix` が効くのは title とグラデーションの id だけで、ノードの id には効かない。同じ id が図の間で重複しうる。
- `redocly build-docs` で React の `Invalid DOM property 'viewbox'` という警告が出るが、出力には影響しない。

### 構文エラー

pele が変換に失敗した図 (構文エラー・未対応の図・制限超過) は置換せず、原文のフェンスを残す。stderr に、ノードの位置・code・message を図ごとに 1 件出す。build は止めない。

```text
mermaid-svg: 図を SVG に変換できません (位置: /path/to/openapi.yaml#/info/description、code: syntax)。<pele の message>
```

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
