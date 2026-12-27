import assert from "node:assert/strict";
import test from "node:test";
import { compareProfiles, parseDataset, profileDataset } from "../src/inspect-data.js";

test("CSV keeps the source line through embedded delimiters and line breaks", () => {
  const result = parseDataset('\uFEFFid;note;cost\r\n001;"first; ""quoted""\r\nsecond";1,25\r\n002;;2,50', "csv");
  assert.equal(result.delimiter, ";");
  assert.deepEqual(result.rows[0], { line: 2, values: ["001", 'first; "quoted"\nsecond', "1,25"] });
  assert.equal(result.rows[1].line, 4);
  const profile = profileDataset(result, new Map(), true);
  assert.equal(profile.fields[0].type, "text");
  assert.equal(profile.fields[2].type, "number");
  assert.equal(profile.fields[2].numeric.min, 1.25);
});

test("findings keep the indexes that drive row filters, and type overrides recompute them", () => {
  const dataset = parseDataset("code,amount\n001,10\n002,11\n003,12\n004,13\n005,14\n006,900\n007,error\n008,\n002,11", "csv");
  const profile = profileDataset(dataset);
  assert.equal(profile.fields[0].type, "text");
  assert.deepEqual([...profile.fields[1].missing], [7]);
  assert.deepEqual([...profile.fields[1].invalid], [6]);
  assert.deepEqual([...profile.fields[1].outlier], [5]);
  const numeric = profile.fields[1].numeric;
  assert.ok(Math.abs(numeric.mean - 971 / 7) < 1e-12);
  assert.equal(numeric.bins.reduce((total, bin) => total + bin.rows.size, 0), 7);
  assert.deepEqual([...numeric.bins.at(-1).rows], [5]);
  assert.deepEqual([...profile.duplicates], [8]);
  const overridden = profileDataset(dataset, new Map([["amount", "text"], ["code", "number"]]));
  assert.equal(overridden.fields[1].invalid.size, 0);
  assert.equal(overridden.fields[0].numeric.min, 1);
  assert.equal(dataset.rows[0].values[0], "001");
});

test("flat JSON supports omitted fields and literal constructor keys", () => {
  const dataset = parseDataset('[{"id":"001","__proto__":"value"},{"id":"002","active":true}]', "json");
  assert.deepEqual(dataset.columns, ["id", "__proto__", "active"]);
  assert.deepEqual(dataset.rows[1].values, ["002", null, true]);
  assert.equal(profileDataset(dataset).totals.missing, 2);
});

test("comparison reports column and finding deltas without merging unrelated columns", () => {
  const baseline = profileDataset(parseDataset("id,amount,old\n001,,x\n002,12,y", "csv"));
  const current = profileDataset(parseDataset("id,amount,new\n001,10,a\n002,12,b", "csv"));
  assert.deepEqual(compareProfiles(current, baseline), [
    { name: "amount", status: "Changed", missing: -1, invalid: 0, outlier: 0 },
    { name: "old", status: "Removed" },
    { name: "new", status: "Added" },
  ]);
});

test("malformed CSV and nested JSON return short diagnostics", () => {
  assert.throws(() => parseDataset('a;b\n1;"unclosed', "csv", ";"), /line 2/);
  assert.throws(() => parseDataset("a,b\n1,2\n3", "csv", ","), /Line 3/);
  assert.throws(() => parseDataset('[{"a":{"nested":1}}]', "json"), /flat JSON/);
});
