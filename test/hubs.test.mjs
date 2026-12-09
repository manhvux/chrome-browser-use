import assert from "node:assert/strict";
import { test } from "node:test";
import { matchHub, matchHubs } from "../src/bridge/hubs.mjs";

const hubs = [
  { name: "acme", email: "team@example.com", profileId: "chrome-1a2b3c4d" },
  { name: "me@example.com", email: "me@example.com", profileId: "chrome-5e6f7a8b" },
];

test("profiles match by extension name, email, email local part or id", () => {
  assert.equal(matchHub(hubs, "Acme"), hubs[0]);
  assert.equal(matchHub(hubs, "team@example.com"), hubs[0]);
  assert.equal(matchHub(hubs, "me"), hubs[1]);
  assert.equal(matchHub(hubs, "chrome-5e6f7a8b"), hubs[1]);
  assert.equal(matchHub(hubs, "other"), null);
});

test("two profiles with the same default name are not guessed", () => {
  const twins = [
    { name: "me@example.com", email: "me@example.com", profileId: "chrome-aaaa0001" },
    { name: "me@example.com", email: "me@example.com", profileId: "chrome-aaaa0002" },
  ];
  assert.equal(matchHub(twins, "me@example.com"), null);
  assert.equal(matchHubs(twins, "me").length, 2);
  assert.equal(matchHub(twins, "chrome-aaaa0002"), twins[1]);
});
