"""Idempotent frontend build, minification, www sync, and precompression pipeline."""
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
WWW = os.path.join(ROOT, "www")
NPX = "npx.cmd" if os.name == "nt" else "npx"

CSS_MINIFY_TARGETS = [
    ("gacha.css", "gacha.min.css"),
    ("pigwash.css", "pigwash.min.css"),
    ("mochitree.css", "mochitree.min.css"),
]

JS_MINIFY_TARGETS = [
    ("jam-app.js", "jam-app.min.js"),
    ("jam-min.js", "jam-min.min.js"),
    ("gacha.js", "gacha.min.js"),
    ("pigwash.js", "pigwash.min.js"),
    ("mochitree.js", "mochitree.min.js"),
]

SYNC_FILES = [
    "index.html",
    "palace.html",
    "jam-min.css",
    "jam-min.js",
    "jam-min.min.js",
    "jam-core.css",
    "hero-entries.css",
    "jam-app.js",
    "jam-app.min.js",
    "games-lazy.js",
    "mochitree-host.js",
    "mochitree-host.css",
    "gacha.css",
    "gacha.min.css",
    "gacha.js",
    "gacha.min.js",
    "pigwash.css",
    "pigwash.min.css",
    "pigwash.js",
    "pigwash.min.js",
    "mochitree.html",
    "mochitree.css",
    "mochitree.min.css",
    "mochitree.js",
    "mochitree.min.js",
    "hls.light.min.js",
    "ggbond.webp",
    "nailoong.webp",
    "cat.webp",
    "ggbond.png",
    "nailoong.png",
    "cat.png",
]

SYNC_DIRS = [
    "mochitree-assets",
    "vendor",
]


def run_esbuild(args):
    cmd = [NPX, "--yes", "esbuild"] + args
    return subprocess.run(cmd, cwd=ROOT, check=True, capture_output=True, text=True, encoding="utf-8")


def minify_css_string(src_path):
    tmp_out = os.path.join(ROOT, f"._tmp_{os.path.basename(src_path)}.min.css")
    try:
        run_esbuild([src_path, "--minify", f"--outfile={tmp_out}"])
        out = open(tmp_out, encoding="utf-8").read().strip()
        assert "</style>" not in out.lower(), f"Unexpected </style> in {src_path}"
        return out
    finally:
        if os.path.exists(tmp_out):
            os.unlink(tmp_out)


def inject_inline_styles_and_clean(rel_html, style_pairs):
    """Minify and inject inline CSS blocks into an HTML entrypoint and strip outer whitespace."""
    html_path = os.path.join(ROOT, rel_html)
    html_new = open(html_path, encoding="utf-8").read()
    for style_id, css_rel in style_pairs:
        css_min = minify_css_string(css_rel)
        html_new, n = re.subn(
            rf'<style id="{re.escape(style_id)}">[\s\S]*?</style>',
            lambda _, sid=style_id, body=css_min: f'<style id="{sid}">{body}</style>',
            html_new,
            count=1,
        )
        assert n == 1, f"Missing inline style anchor #{style_id} in {rel_html} ({n})"

    # Strip HTML comments and per-line leading/trailing whitespace outside <style>/<script>
    parts = re.split(r"(<(?:style|script)[^>]*>[\s\S]*?</(?:style|script)>)", html_new)
    for i in range(0, len(parts), 2):
        seg = re.sub(r"<!--[\s\S]*?-->", "", parts[i])
        seg = "\n".join(line.strip() for line in seg.splitlines() if line.strip())
        parts[i] = seg
    html_final = "\n".join(p for p in parts if p)
    if not html_final.endswith("\n"):
        html_final += "\n"

    with open(html_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(html_final)


def build_assets():
    print("[1/4] Minifying inline homepage & palace CSS via esbuild...")
    inject_inline_styles_and_clean("index.html", [("jamMinCss", "jam-min.css")])
    inject_inline_styles_and_clean(
        "palace.html",
        [("jamCoreCss", "jam-core.css"), ("heroEntriesCss", "hero-entries.css")],
    )

    print("[2/4] Minifying CSS & JS bundles via esbuild...")
    for src, dst in CSS_MINIFY_TARGETS:
        run_esbuild([src, "--minify", f"--outfile={dst}"])
    for src, dst in JS_MINIFY_TARGETS:
        run_esbuild([src, "--minify", "--target=es2020", f"--outfile={dst}"])
        subprocess.run(["node", "--check", dst], cwd=ROOT, check=True)


def sync_www():
    print("[3/4] Syncing assets to www/...")
    os.makedirs(WWW, exist_ok=True)
    for rel in SYNC_FILES:
        src = os.path.join(ROOT, rel)
        dst = os.path.join(WWW, rel)
        assert os.path.isfile(src), f"Missing source file: {src}"
        shutil.copy2(src, dst)

    for d in SYNC_DIRS:
        src_dir = os.path.join(ROOT, d)
        dst_dir = os.path.join(WWW, d)
        assert os.path.isdir(src_dir), f"Missing source dir: {src_dir}"
        os.makedirs(dst_dir, exist_ok=True)
        src_names = set(os.listdir(src_dir))
        for name in os.listdir(dst_dir):
            base = re.sub(r"\.(br|zst|gz)$", "", name)
            if base not in src_names:
                p = os.path.join(dst_dir, name)
                if os.path.isfile(p):
                    os.unlink(p)
        for name in src_names:
            sp = os.path.join(src_dir, name)
            dp = os.path.join(dst_dir, name)
            if os.path.isfile(sp):
                shutil.copy2(sp, dp)


def precompress_www():
    print("[4/4] Generating Brotli-11, Zstd-19, and Gzip-9 precompressed sidecars in www/...")
    node_script = r"""
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const WWW = path.resolve("www");
const EXTS = new Set([".html", ".js", ".css"]);
const COMP_EXTS = new Set([".br", ".zst", ".gz"]);

function walk(dir) {
  let out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out = out.concat(walk(full));
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

const allFiles = walk(WWW);
// Clean stale sidecars first
for (const f of allFiles) {
  const ext = path.extname(f).toLowerCase();
  if (COMP_EXTS.has(ext)) {
    const base = f.slice(0, -ext.length);
    if (!fs.existsSync(base) || !EXTS.has(path.extname(base).toLowerCase())) {
      fs.unlinkSync(f);
    }
  }
}

const targets = walk(WWW).filter((f) => EXTS.has(path.extname(f).toLowerCase())).sort();
const rows = [];
for (const f of targets) {
  const raw = fs.readFileSync(f);
  const gz = zlib.gzipSync(raw, { level: 9 });
  const br = zlib.brotliCompressSync(raw, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  const zst = zlib.zstdCompressSync(raw, {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 },
  });
  const writeIfSmaller = (suffix, buf) => {
    const outPath = f + suffix;
    if (buf.length < raw.length) {
      fs.writeFileSync(outPath, buf);
      return buf.length;
    }
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    return null;
  };
  const gzLen = writeIfSmaller(".gz", gz);
  const brLen = writeIfSmaller(".br", br);
  const zstLen = writeIfSmaller(".zst", zst);
  rows.push({
    file: path.relative(WWW, f).replace(/\\/g, "/"),
    raw: raw.length,
    gz: gzLen ?? raw.length,
    br: brLen ?? raw.length,
    zst: zstLen ?? raw.length,
  });
}

console.log("");
console.log("FILE".padEnd(34) + "RAW".padStart(9) + "GZ-9".padStart(9) + "BR-11".padStart(9) + "ZST-19".padStart(9));
console.log("-".repeat(70));
for (const r of rows) {
  console.log(
    r.file.padEnd(34) +
    String(r.raw).padStart(9) +
    String(r.gz).padStart(9) +
    String(r.br).padStart(9) +
    String(r.zst).padStart(9)
  );
}
"""
    subprocess.run(["node", "-e", node_script], cwd=ROOT, check=True)


if __name__ == "__main__":
    build_assets()
    sync_www()
    precompress_www()
    print("\nBuild & precompression complete!")
