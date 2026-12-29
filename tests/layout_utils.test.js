const test = require("node:test");
const assert = require("node:assert/strict");
const facing = require("../web/layout_utils.js");

test("directional buildings use their real discrete rotation steps", () => {
  assert.equal(facing.directionStep("firespitter"), 90);
  assert.equal(facing.directionStep("air-sweeper"), 45);
  assert.equal(facing.rotateFacing("firespitter", 0), 90);
  assert.equal(facing.rotateFacing("air-sweeper", 0), 90);
});

test("imported angles normalize and snap to supported orientations", () => {
  assert.equal(facing.normalizeFacing("firespitter", 359), 0);
  assert.equal(facing.normalizeFacing("air-sweeper", 359), 0);
  assert.equal(facing.normalizeFacing("air-sweeper", 224), 225);
  assert.equal(facing.normalizeFacing("firespitter", "not-an-angle"), null);
});

test("base mirroring reflects each directional angle", () => {
  assert.equal(facing.mirrorFacing("air-sweeper", 45), 135);
  assert.equal(facing.mirrorFacing("firespitter", 90), 90);
  assert.equal(facing.mirrorFacing("air-sweeper", 270), 270);
});
