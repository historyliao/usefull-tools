import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const src = new URL("../src/", import.meta.url);

test("MV3 清单：页面标记只申请需要的权限，并按 http(s) 主机注入内容脚本", async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.json", src), "utf8"));
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "页面标记");
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual([...manifest.permissions].sort(), ["contextMenus", "scripting", "storage"]);
  assert.deepEqual([...manifest.host_permissions].sort(), ["http://*/*", "https://*/*"]);
  assert.equal("optional_host_permissions" in manifest, false);
  assert.equal(manifest.minimum_chrome_version, "150");
  assert.equal(manifest.background.type, "module");
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.ok(manifest.commands._execute_action.suggested_key);

  assert.equal(manifest.content_scripts.length, 1);
  const script = manifest.content_scripts[0];
  assert.deepEqual([...script.matches].sort(), ["http://*/*", "https://*/*"]);
  assert.deepEqual(script.js, ["content.js"]);
  assert.equal(script.all_frames, false);
});

test("清单与界面引用的图标、脚本和样式都存在，PNG 图标尺寸正确", async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.json", src), "utf8"));
  const html = await readFile(new URL("popup.html", src), "utf8");

  const icons = new Set([
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ]);
  for (const icon of icons) {
    const data = await readFile(new URL(icon, src));
    assert.equal(data.subarray(1, 4).toString("ascii"), "PNG", icon);
    const size = Number(icon.match(/(\d+)\.png$/)[1]);
    assert.equal(data.readUInt32BE(16), size, `${icon} width`);
    assert.equal(data.readUInt32BE(20), size, `${icon} height`);
  }

  assert.ok((await stat(new URL(manifest.background.service_worker, src))).isFile());
  for (const contentScript of manifest.content_scripts) {
    for (const file of contentScript.js) {
      assert.ok((await stat(new URL(file, src))).isFile(), file);
    }
  }
  for (const [, reference] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (/^https?:/.test(reference)) continue;
    assert.ok((await stat(new URL(reference, src))).isFile(), reference);
  }
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, "不应有内联脚本");
});

test("背景脚本、内容脚本、弹窗脚本和共享模块通过语法检查", () => {
  for (const file of ["background.js", "content.js", "popup.js", "tab-menu.js", "mark-utils.js"]) {
    const result = spawnSync(process.execPath, ["--check", new URL(file, src).pathname], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
  }
});
