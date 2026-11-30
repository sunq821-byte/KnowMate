# 阶段 1 PDF 夹具

全部为自造短文，无版权教材。用例对应关系见 `docs/TESTING.md` §3。

## 入库夹具（本目录）

重新生成：

```powershell
pip install pypdf            # 仅 FX-ENCRYPT 需要
pnpm fixtures:gen            # = node scripts/generate-fixtures.mjs
```

| 文件 | 制作方式 | 预期 |
|------|----------|------|
| `FX-TOC.pdf` | pdfkit，3 页中文正文 + 3 个书签（outline） | `ready`，章节 `source_type=toc` |
| `FX-DUP.pdf` | `FX-TOC.pdf` 的字节副本 | `E_DUPLICATE_FILE` |
| `FX-NOTOC.pdf` | pdf-lib，2 页英文正文，无书签 | 可学习，`full` / `inferred` 章节 |
| `FX-SCAN.pdf` | pdf-lib，2 张空白页，无文本层 | `no_text` |
| `FX-PARTIAL.pdf` | pdfkit 3 页中文，再用 pdf-lib 把页树第 2 项换成 `Count=1`、`Kids` 指向不存在对象的 Pages 节点；pdfjs 取第 2 页抛错 | `partial`，`failed_pages=[2]` |
| `FX-ENCRYPT.pdf` | pdf-lib 明文 1 页 → `python scripts/encrypt-pdf.py <in> <out> fixture`（pypdf，RC4-128） | pdf-lib `isEncrypted=true` → `E_PDF_ENCRYPTED` |
| `FX-EMPTY.pdf` | 0 字节 | `E_FILE_EMPTY` |
| `FX-CORRUPT.pdf` | `%PDF-1.4` 头 + 无效内容 | `E_FILE_CORRUPT` |
| `not-pdf.txt` | 纯文本 | `E_FILE_TYPE` |

- FX-ENCRYPT 的密码是公开的夹具值 `fixture`，不是秘密。也可以用 qpdf 生成等价文件：`qpdf --encrypt fixture fixture 128 -- plain.pdf FX-ENCRYPT.pdf`。
- 中文字体默认用 `C:\Windows\Fonts\NotoSansSC-VF.ttf`（SIL Open Font License），pdfkit 只嵌入用到的字形子集；换字体时设置环境变量 `KM_FIXTURE_CJK_FONT`。不用 Helvetica 写中文：抽出来是乱码，检索无效。
- FX-PARTIAL 中原第 2 页对象（含「摩擦系数」）作为孤儿对象留在文件里，用来断言失败页内容不会被召回。
- pdfkit 会写入创建时间，重新生成后文件哈希会变；FX-DUP 每次都重新从 FX-TOC 复制。

## 运行时夹具（不入库）

`scripts/generate-gate-fixtures.mjs <outDir>` 写到临时目录。`pnpm gate:stage1` 会以 `ELECTRON_RUN_AS_NODE=1` 自动调用它，跑完随门禁临时目录一起删除。

| 文件 | 内容 | 预期 / 用途 |
|------|------|-------------|
| `FX-LARGE-SIZE.pdf` | 有效 PDF + 51 MB 未压缩流对象 | `E_FILE_TOO_LARGE` |
| `FX-LARGE-PAGES.pdf` | 201 页 | `E_FILE_TOO_MANY_PAGES` |
| `FX-SLOW.pdf` | 190 页、每页 100 行英文（≤ 200 页上限） | TC-EX-05 取消、TC-EX-06 结束进程时仍处于 `parsing` |
