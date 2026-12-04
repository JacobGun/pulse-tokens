import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateArtifactsRoot } from "../src/core/artifact-path.mjs";
import {
  PIPELINE_ROOT,
  REPOSITORY_ROOT
} from "../src/config.mjs";

test("accepts only the candidate directory beneath the pipeline root", () => {
  const candidate = path.join(PIPELINE_ROOT, ".generated", "web");

  assert.equal(
    validateArtifactsRoot(PIPELINE_ROOT, candidate),
    candidate
  );
});

test("rejects repository root and token package paths", () => {
  const tokenPackage = path.join(REPOSITORY_ROOT, "packages", "tokens");

  assert.throws(
    () => validateArtifactsRoot(PIPELINE_ROOT, REPOSITORY_ROOT),
    /inside the project root/
  );
  assert.throws(
    () => validateArtifactsRoot(PIPELINE_ROOT, tokenPackage),
    /inside the project root/
  );
  assert.throws(
    () => validateArtifactsRoot(
      PIPELINE_ROOT,
      path.join(tokenPackage, "src", "pulse-light.css")
    ),
    /inside the project root/
  );
});

test("rejects protected and traversal paths", () => {
  for (const protectedPath of ["src", "test", ".git"]) {
    assert.throws(
      () => validateArtifactsRoot(
        PIPELINE_ROOT,
        path.join(PIPELINE_ROOT, protectedPath)
      ),
      /protected project path/
    );
  }

  assert.throws(
    () => validateArtifactsRoot(
      PIPELINE_ROOT,
      path.resolve(PIPELINE_ROOT, "..", "..", "sibling")
    ),
    /inside the project root/
  );
  assert.throws(
    () => validateArtifactsRoot(
      PIPELINE_ROOT,
      path.parse(PIPELINE_ROOT).root
    ),
    /inside the project root|filesystem root/
  );
});

test("rejects an existing file as an output directory", () => {
  const temporaryRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "pulse-token-path-file-")
  );
  try {
    const existingFile = path.join(temporaryRoot, "existing.txt");
    fs.writeFileSync(existingFile, "test");

    assert.throws(
      () => validateArtifactsRoot(temporaryRoot, existingFile),
      /existing file/
    );
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test("rejects a canonical path that escapes through a directory symlink", () => {
  const temporaryRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "pulse-token-path-link-")
  );
  try {
    const projectRoot = path.join(temporaryRoot, "project");
    const outside = path.join(temporaryRoot, "outside");
    const generated = path.join(projectRoot, ".generated");
    fs.mkdirSync(projectRoot);
    fs.mkdirSync(outside);
    fs.mkdirSync(generated);
    const link = path.join(generated, "escape");
    fs.symlinkSync(outside, link, "junction");

    assert.throws(
      () => validateArtifactsRoot(
        projectRoot,
        path.join(link, "candidate")
      ),
      /resolve inside the project root/
    );
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
