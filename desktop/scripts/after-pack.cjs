// electron-builder afterPack hook: copies the staged server (desktop/out/stage/server,
// node_modules included) into the app's resources. extraResources drops node_modules,
// so the server goes in here instead, before signing and before the installer is made.
const { cpSync, existsSync } = require("node:fs");
const { join } = require("node:path");

exports.default = async function afterPack(context) {
  const stage = join(__dirname, "..", "out", "stage", "server");
  if (!existsSync(join(stage, "node_modules"))) throw new Error(`no staged server at ${stage}: run scripts/stage-server.mjs first`);
  const name = context.packager.appInfo.productFilename;
  const resources =
    context.electronPlatformName === "darwin" ? join(context.appOutDir, `${name}.app`, "Contents", "Resources") : join(context.appOutDir, "resources");
  cpSync(stage, join(resources, "server"), {
    recursive: true,
    // node_modules/.bin holds symlinks that codesign refuses inside a bundle; the server needs none
    filter: (p) => !/\.(map|md|d\.ts)$/.test(p) && !/[\\/]\.bin([\\/]|$)/.test(p),
  });
  console.log(`  • server copied into ${join(resources, "server")}`);
};
