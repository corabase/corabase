/**
 * The package's own jest setup, plus the entry point a function file imports: the package
 * has no test that loads one, and there is no build in the tree to resolve it from.
 */
const path = require("node:path");
const base = require("../../jest.config.cjs");

module.exports = {
    ...base,
    rootDir: path.resolve(__dirname, "../.."),
    moduleNameMapper: {
        "^@corabase/server/functions$": "<rootDir>/../server/src/functions/index.ts",
        ...base.moduleNameMapper
    }
};
