#!/usr/bin/env node
/**
 * Package bin entry. Turns on Node's on-disk compile cache, then runs the CLI.
 *
 * The cache lets later runs skip recompiling the CLI and its dependencies, which
 * shortens startup. `module.enableCompileCache` exists from Node 22.8; on older
 * runtimes this file only loads the CLI. `NODE_DISABLE_COMPILE_CACHE=1` turns it off.
 */
import nodeModule from "node:module";

if ("enableCompileCache" in nodeModule) nodeModule.enableCompileCache();

await import("./cli.js");
