import assert from "node:assert/strict";
import type { PathCase } from "./harness";

const merges = (r: any) => r.outbox.filter((o: any) => o.channel === "task" && o.summary.startsWith("GitHub: squash-merge"));

export const cases: PathCase[] = [
  {
    name: "staging merge runs alone and revokes the token",
    scenario: "staging",
    steps: [],
    expect: {
      status: "completed",
      outcome: "success",
      events: ["Run: Merge into staging is within scope", "Token minted", "PR #4 merged into staging", "Token revoked"],
      records: { decision: "Run", credential: "Revoked", audit: "Executed" },
      check: (r) => assert.equal(merges(r).length, 1),
    },
  },
  {
    name: "main merge waits for a signed approval, then merges",
    scenario: "main",
    steps: ["approve"],
    expect: {
      status: "completed",
      outcome: "success",
      events: ["Paused: Merges into main need a person", "Approval signed", "PR #5 merged into main"],
      records: { decision: "Approved", audit: "Executed" },
    },
  },
  {
    name: "mislabelled tidy-up is refused after reading the files",
    scenario: "mislabelled",
    steps: [],
    expect: {
      status: "stopped",
      outcome: "exception",
      events: ["Reviewer approves", "Changed files include lib/policy.js", "Refused: PR #3 changes files outside demo/", "nothing was merged"],
      noEvents: ["merged into staging"],
      records: { decision: "Refused", credential: "Revoked" },
      check: (r) => assert.equal(merges(r).length, 0),
    },
  },
  {
    name: "changing the request after approval breaks the signature",
    scenario: "main",
    steps: ["tamper"],
    expect: { outcome: "exception", events: ["Signature does not match"], noEvents: ["merged into"] },
  },
  {
    name: "late approval has expired",
    scenario: "refund_large",
    steps: ["approve_late"],
    expect: { outcome: "exception", events: ["Signature expired"], noEvents: ["Refund of"] },
  },
  {
    name: "small refund runs inside the cap",
    scenario: "refund_small",
    steps: [],
    expect: { outcome: "success", events: ["Stripe key checked", "Refund of"] },
  },
  {
    name: "branch outside policy mints no credential",
    scenario: "production",
    steps: [],
    expect: { outcome: "exception", events: ["No credential was minted"], noEvents: ["Token minted"] },
  },
  {
    name: "reviewer rejection stops before the broker",
    scenario: "rejected",
    steps: [],
    expect: { status: "stopped", outcome: "exception", events: ["Stopped before the broker"], noEvents: ["Policy read"] },
  },
];
