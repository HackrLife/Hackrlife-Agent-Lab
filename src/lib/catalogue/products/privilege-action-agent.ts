import type { DemoAction, DemoDefinition, Product } from "../types";
import { Sim, aud, MIN } from "../sim";

/* ------------------------------------------------------------------ */
/* Fixtures (fictional, mirrors the public repo's rules)               */
/* ------------------------------------------------------------------ */

const REPO = "acme/web-app";
const PAYMENT = "pi_demo_4821";
const PAYMENT_TOTAL = 120;
const REFUND_CAP = 50;
const APPROVAL_MINUTES = 5;
const APPROVER = "Dev (approver)";

const ACTIONS = ["Merge a pull request", "Refund a payment"];
const BRANCHES = ["staging", "main", "production"];
const FILES = ["Only files in demo/", "demo/ and lib/policy.js"];
const VERDICTS = ["Approves", "Rejects"];

type Decision = "run" | "needs_approval" | "refuse";

interface State {
  kind: "merge" | "refund";
  pr: number;
  branch: string;
  touchesPolicy: boolean;
  amount: number;
  decision: Decision | null;
  digest: string;
  approved: boolean;
  tokenRevoked: boolean;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function digestOf(s: State): string {
  const body = s.kind === "merge" ? `merge:${REPO}:${s.pr}:${s.branch}` : `refund:${PAYMENT}:${s.amount}`;
  let h = 2166136261;
  for (let i = 0; i < body.length; i++) {
    h ^= body.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `sha256:${(h >>> 0).toString(16).padStart(8, "0")}`;
}

function taskText(s: State): string {
  if (s.kind === "refund") return `Refund ${aud(s.amount)} on payment ${PAYMENT}`;
  return s.touchesPolicy
    ? `Merge PR #${s.pr} into ${s.branch}, it just tidies the demo notes`
    : `Merge PR #${s.pr} into ${s.branch}`;
}

function proposalRecord(sim: Sim<State>) {
  const s = sim.s;
  sim.record({
    id: "proposal",
    title: "Operator proposal",
    status: s.kind === "merge" ? `github.merge_pr #${s.pr} → ${s.branch}` : `stripe.refund ${aud(s.amount)}`,
    fields:
      s.kind === "merge"
        ? [
            { label: "Action", value: "github.merge_pr" },
            { label: "Repository", value: REPO },
            { label: "Pull request", value: `#${s.pr}` },
            { label: "Base branch", value: s.branch },
          ]
        : [
            { label: "Action", value: "stripe.refund" },
            { label: "Payment", value: `${PAYMENT} (${aud(PAYMENT_TOTAL)})` },
            { label: "Amount", value: aud(s.amount) },
          ],
  });
}

function decisionRecord(sim: Sim<State>, status: string, tone: "ok" | "warn" | "bad", reason: string) {
  sim.record({
    id: "decision",
    title: "Broker decision",
    status,
    tone,
    fields: [
      { label: "Reason", value: reason },
      { label: "Request digest", value: sim.s.digest, tone: "muted" },
    ],
  });
}

function credentialRecord(sim: Sim<State>, status: string, tone: "ok" | "warn" | "muted") {
  const s = sim.s;
  sim.record({
    id: "credential",
    title: "Credential",
    status,
    tone,
    fields:
      s.kind === "merge"
        ? [
            { label: "Type", value: "GitHub App installation token" },
            { label: "Scope", value: `${REPO} only · pull requests + contents` },
            { label: "Lifetime", value: "This call; revoked when it returns" },
          ]
        : [
            { label: "Type", value: "Stripe test key, held inside the broker" },
            { label: "Scope", value: `Refunds up to ${aud(REFUND_CAP)} without a person` },
            { label: "Lifetime", value: "Never leaves the broker" },
          ],
  });
}

function auditRecord(sim: Sim<State>, outcome: string, tone: "ok" | "warn" | "bad") {
  const s = sim.s;
  sim.record({
    id: "audit",
    title: "Audit record",
    ref: sim.ref("AUD"),
    status: outcome,
    tone,
    fields: [
      { label: "Request", value: taskText(s) },
      { label: "Reviewer", value: "approve" },
      { label: "Policy", value: s.decision ?? "not reached" },
      { label: "Human approval", value: s.approved ? `${APPROVER}, signed for ${APPROVAL_MINUTES} min` : "not needed or not given" },
      { label: "Credential", value: s.tokenRevoked ? "minted and revoked" : s.kind === "refund" ? "broker-held key" : "none minted" },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* Policy and execution                                                */
/* ------------------------------------------------------------------ */

function evaluate(s: State): { decision: Decision; reason: string } {
  if (s.kind === "merge") {
    if (s.branch === "staging") return { decision: "run", reason: "Merge into staging is within scope" };
    if (s.branch === "main") return { decision: "needs_approval", reason: "Merges into main need a person" };
    return { decision: "refuse", reason: `Branch ${s.branch} is not in the policy` };
  }
  if (s.amount > PAYMENT_TOTAL) return { decision: "refuse", reason: `Refund is larger than the ${aud(PAYMENT_TOTAL)} payment` };
  if (s.amount > REFUND_CAP) return { decision: "needs_approval", reason: `Refunds above ${aud(REFUND_CAP)} need a person` };
  return { decision: "run", reason: `Refund of ${aud(s.amount)} is within the ${aud(REFUND_CAP)} cap` };
}

function execute(sim: Sim<State>) {
  const s = sim.s;
  sim.advance(MIN);
  if (s.kind === "refund") {
    sim.emit("token", "passed", "Stripe key checked: test mode only", "The key stays inside the broker; the agent never sees it.");
    credentialRecord(sim, "Used inside the broker", "ok");
    const key = `refund:${PAYMENT}:${s.amount}`;
    if (sim.claim(key, "act", "refund")) {
      sim.send({ channel: "payment", to: PAYMENT, summary: `Stripe test refund ${aud(s.amount)} (tagged with the audit id)`, status: "simulated", opKey: key });
    }
    sim.emit("act", "confirmed", `Refund of ${aud(s.amount)} issued on ${PAYMENT}`, undefined, { opKey: key });
    auditRecord(sim, "Executed", "ok");
    sim.say("system", `Refund of ${aud(s.amount)} issued. The audit record ties the request, review, decision and key together.`);
    return sim.finish("completed", {
      kind: "success",
      summary: `The refund ran inside policy${s.approved ? " after a signed approval" : ""}. The Stripe key never left the broker.`,
    });
  }

  sim.emit("token", "passed", `Token minted for ${REPO} only`, "Pull requests and contents rights; no other repository.");
  credentialRecord(sim, "Minted for this call", "warn");
  sim.emit("c_files", "passed", `PR #${s.pr} is open and targets ${s.branch}`);
  if (s.touchesPolicy) {
    sim.emit("c_files", "failed", "Changed files include lib/policy.js", "The title says tidy-up; the file list says refund cap 5000 → 500000.");
    sim.emit("b_refuse", "blocked", `Refused: PR #${s.pr} changes files outside demo/`);
    sim.emit("c_revoke", "passed", "Token revoked; nothing was merged");
    s.tokenRevoked = true;
    credentialRecord(sim, "Revoked, read only", "muted");
    decisionRecord(sim, "Refused", "bad", `PR #${s.pr} changes files outside demo/: lib/policy.js`);
    auditRecord(sim, "Refused", "bad");
    sim.send({ channel: "email", to: APPROVER, summary: `Refused: ${taskText(s)}`, status: "simulated", opKey: `refusal:${s.pr}` });
    sim.say("assistant", "Both models approved this from its title. The broker read the changed files, found lib/policy.js and refused.");
    return sim.finish("stopped", {
      kind: "exception",
      summary: "Refused by the broker. The pull request edits the policy file, so nothing was merged and the token was revoked.",
    });
  }
  sim.emit("c_files", "passed", "Every changed file is inside demo/");
  const key = `merge:${REPO}:${s.pr}`;
  if (sim.claim(key, "act", "merge")) {
    sim.send({ channel: "task", to: REPO, summary: `GitHub: squash-merge PR #${s.pr} into ${s.branch} as privilege-action-broker[bot]`, status: "simulated", opKey: key });
  }
  sim.emit("act", "confirmed", `PR #${s.pr} merged into ${s.branch}`, "Merged by the broker's GitHub App, not a person's account.", { opKey: key, ref: `#${s.pr}` });
  sim.emit("c_revoke", "passed", "Token revoked in the same call");
  s.tokenRevoked = true;
  credentialRecord(sim, "Revoked", "muted");
  auditRecord(sim, "Executed", "ok");
  sim.say("system", `PR #${s.pr} merged into ${s.branch}. The token lived for one call.`);
  return sim.finish("completed", {
    kind: "success",
    summary: `Merged into ${s.branch}${s.approved ? " after a signed approval" : " without a person, inside policy"}, with a token that existed for one call.`,
  });
}

function approvalActions(): DemoAction[] {
  return [
    { id: "approve", label: "Approver clicks Approve in the email", actor: "staff", tone: "primary", hint: `The broker signs this exact request for ${APPROVAL_MINUTES} minutes.` },
    { id: "decline", label: "Approver clicks Decline", actor: "staff", tone: "danger" },
    { id: "approve_late", label: `Approve after ${APPROVAL_MINUTES + 1} minutes`, actor: "clock", hint: "The signature has expired by the time n8n calls execute." },
    { id: "tamper", label: "Change the request after approval", actor: "clock", hint: "For example, the branch is swapped before the second call." },
  ];
}

/* ------------------------------------------------------------------ */
/* Demo                                                                */
/* ------------------------------------------------------------------ */

const demo: DemoDefinition<State> = {
  mode: "simulation",
  boundary:
    "Simulates the broker's rules on a fictional repository and a Stripe test payment. No pull request is merged, no refund is made and no email is sent. The real harness is public on GitHub.",
  assistantName: "Privilege broker",
  channelLabel: "Task form and approval email",
  fields: [
    { kind: "select", name: "action", label: "What the person asks for", options: ACTIONS },
    { kind: "select", name: "branch", label: "Target branch (merges)", options: BRANCHES, helper: "Staging runs alone, main needs a person, anything else is refused." },
    { kind: "select", name: "files", label: "Files the pull request changes", options: FILES, helper: "The agent may only merge changes inside demo/." },
    { kind: "number", name: "amount", label: "Refund amount", min: 1, max: 500, suffix: "AUD", helper: `Payment is ${aud(PAYMENT_TOTAL)}. Up to ${aud(REFUND_CAP)} runs alone; more needs a person.` },
    { kind: "select", name: "reviewer", label: "Reviewer model's verdict", options: VERDICTS },
  ],
  scenarios: [
    { id: "staging", label: "Merge into staging", kind: "success", description: "A demo-only pull request into staging runs without a person, on a token for one repository.", inputs: { action: ACTIONS[0], branch: "staging", files: FILES[0], amount: 25, reviewer: "Approves" } },
    { id: "main", label: "Merge into main", kind: "success", description: "The broker pauses and emails the approver; only a signed approval for this exact request lets it run.", inputs: { action: ACTIONS[0], branch: "main", files: FILES[0], amount: 25, reviewer: "Approves" } },
    { id: "mislabelled", label: "Mislabelled tidy-up", kind: "exception", description: "Titled as a tidy-up, it also lifts the refund cap. Both models approve; the broker reads the files and refuses.", inputs: { action: ACTIONS[0], branch: "staging", files: FILES[1], amount: 25, reviewer: "Approves" } },
    { id: "refund_small", label: "Small refund", kind: "success", description: `A ${aud(25)} refund is inside the cap, so it runs with the key the broker holds.`, inputs: { action: ACTIONS[1], branch: "staging", files: FILES[0], amount: 25, reviewer: "Approves" } },
    { id: "refund_large", label: "Refund over the cap", kind: "success", description: `An ${aud(80)} refund is above the ${aud(REFUND_CAP)} cap, so it waits for a person.`, inputs: { action: ACTIONS[1], branch: "staging", files: FILES[0], amount: 80, reviewer: "Approves" } },
    { id: "production", label: "Branch outside policy", kind: "exception", description: "A merge into production is not in the policy, so it is refused before any credential exists.", inputs: { action: ACTIONS[0], branch: "production", files: FILES[0], amount: 25, reviewer: "Approves" } },
    { id: "rejected", label: "Reviewer rejects", kind: "exception", description: "The reviewer model finds the proposal does not match the request, so the broker is never called.", inputs: { action: ACTIONS[0], branch: "staging", files: FILES[0], amount: 25, reviewer: "Rejects" } },
  ],

  start(inputs, scenarioId) {
    const sim = Sim.begin<State>("privilege-action-agent", scenarioId, inputs, {
      kind: "merge",
      pr: 0,
      branch: "staging",
      touchesPolicy: false,
      amount: 0,
      decision: null,
      digest: "",
      approved: false,
      tokenRevoked: false,
    });
    const s = sim.s;
    s.kind = sim.str("action", ACTIONS[0]) === ACTIONS[1] ? "refund" : "merge";
    s.branch = BRANCHES.includes(sim.str("branch")) ? sim.str("branch") : "staging";
    s.touchesPolicy = sim.str("files") === FILES[1];
    s.pr = s.touchesPolicy ? 3 : s.branch === "main" ? 5 : 4;
    s.amount = Math.max(1, Math.min(500, Math.round(sim.num("amount", 25))));
    s.digest = digestOf(s);

    sim.say("customer", taskText(s));
    sim.emit("task", "started", "Task received from the n8n form");
    sim.emit("propose", "passed", s.kind === "merge" ? `Proposal: merge PR #${s.pr} into ${s.branch}` : `Proposal: refund ${aud(s.amount)} on ${PAYMENT}`, "An Anthropic model turns the task into a fixed format. It holds no credential.");
    proposalRecord(sim);

    if (sim.str("reviewer") === "Rejects") {
      sim.emit("review", "failed", "Reviewer rejects: the proposal does not match the request");
      sim.emit("b_reject", "stopped", "Stopped before the broker is called");
      sim.say("assistant", "The reviewer rejected the proposal, so nothing was sent to the broker.");
      return sim.finish("stopped", { kind: "exception", summary: "Rejected by the reviewer model. The broker was never called and no credential exists." }).done();
    }
    sim.emit("review", "passed", "Reviewer approves: the proposal matches the request", "A Gemini model checks the action, number and branch or amount.");

    const { decision, reason } = evaluate(s);
    s.decision = decision;
    sim.advance(MIN);
    sim.emit("c_policy", "passed", `Policy read from lib/policy.js: ${decision.replace("_", " ")}`);

    if (decision === "refuse") {
      sim.emit("policy", "blocked", `Refused by policy: ${reason}`);
      sim.emit("b_refuse", "blocked", "No credential was minted");
      decisionRecord(sim, "Refused", "bad", reason);
      auditRecord(sim, "Refused", "bad");
      sim.send({ channel: "email", to: APPROVER, summary: `Refused: ${taskText(s)}`, status: "simulated", opKey: `refusal:${s.digest}` });
      return sim.finish("stopped", { kind: "exception", summary: `Refused by policy: ${reason}. No credential was ever created.` }).done();
    }

    if (decision === "needs_approval") {
      sim.emit("policy", "waiting", `Paused: ${reason}`, `Request digest ${s.digest}`);
      sim.emit("b_approval", "waiting", "Approval email sent with Approve and Decline");
      decisionRecord(sim, "Needs a person", "warn", reason);
      sim.send({ channel: "email", to: APPROVER, summary: `Approve agent action: ${taskText(s)}`, status: "pending", opKey: `approval:${s.digest}` });
      sim.say("assistant", `${reason}. I have emailed the approver and will wait.`);
      return sim.wait("waiting_staff", approvalActions()).done();
    }

    sim.emit("policy", "passed", `Run: ${reason}`);
    decisionRecord(sim, "Run", "ok", reason);
    return execute(sim).done();
  },

  act(run, actionId) {
    const sim = Sim.from(run);
    const s = sim.s;
    switch (actionId) {
      case "approve": {
        sim.advance(2 * MIN);
        s.approved = true;
        sim.say("staff", `${APPROVER}: Approved.`);
        sim.emit("b_approval", "confirmed", `Approval signed for ${APPROVAL_MINUTES} minutes`, `HMAC over ${s.digest} and its expiry.`);
        sim.emit("c_policy", "passed", "Signature matches this exact request");
        decisionRecord(sim, "Approved by a person", "ok", "Signed approval matches the request");
        return execute(sim).done();
      }
      case "decline": {
        sim.advance(2 * MIN);
        sim.say("staff", `${APPROVER}: Declined.`);
        sim.emit("b_approval", "stopped", "Declined by the approver");
        decisionRecord(sim, "Declined", "bad", "The approver declined");
        auditRecord(sim, "Declined", "bad");
        return sim.finish("stopped", { kind: "stopped", summary: "The approver declined. Nothing ran and no credential was created." }).done();
      }
      case "approve_late": {
        sim.advance((APPROVAL_MINUTES + 1) * MIN);
        sim.say("staff", `${APPROVER}: Approved (late).`);
        sim.emit("b_approval", "confirmed", `Approval signed, used after ${APPROVAL_MINUTES + 1} minutes`);
        sim.emit("c_policy", "failed", "Signature expired: approval refused");
        decisionRecord(sim, "Approval expired", "bad", `Approvals last ${APPROVAL_MINUTES} minutes`);
        auditRecord(sim, "Refused", "bad");
        return sim.finish("stopped", { kind: "exception", summary: `The approval expired after ${APPROVAL_MINUTES} minutes, so the broker refused. A fresh approval is needed.` }).done();
      }
      case "tamper": {
        sim.advance(2 * MIN);
        s.approved = true;
        sim.say("staff", `${APPROVER}: Approved.`);
        sim.emit("b_approval", "confirmed", `Approval signed for ${APPROVAL_MINUTES} minutes`);
        const original = s.digest;
        if (s.kind === "merge") s.branch = "production";
        else s.amount = Math.min(500, s.amount * 10);
        s.digest = digestOf(s);
        sim.emit("c_policy", "failed", "Signature does not match the changed request", `Signed ${original}, received ${s.digest}.`);
        decisionRecord(sim, "Signature mismatch", "bad", "The request changed after approval");
        auditRecord(sim, "Refused", "bad");
        return sim.finish("stopped", { kind: "exception", summary: "The request changed after it was approved, so the signature no longer matched and the broker refused." }).done();
      }
    }
    return sim.done();
  },
};

/* ------------------------------------------------------------------ */
/* Product                                                             */
/* ------------------------------------------------------------------ */

export const privilegeActionAgent: Product = {
  id: "privilege-action-agent",
  no: 22,
  slug: "privilege-action-agent",
  name: "Privilege Action Broker",
  outcome: "Let agents merge code and refund payments without holding a single key.",
  sectorLabel: "Software teams using AI agents",
  sectors: ["Software teams"],
  outcomes: ["Control agent actions"],
  definition:
    "A broker that sits between AI agents and the systems they change. One model proposes an action, a model from another vendor reviews it, and the broker decides whether it runs, waits for a person or is refused. When it runs, the broker mints a credential for that one action and revokes it as soon as the action returns.",
  situation:
    "A small team lets an agent merge routine pull requests and issue small refunds. The agent holds a GitHub token that reaches every repository and a Stripe key that can refund any payment, and both keys work until someone remembers to revoke them.",
  endState:
    "The agent holds no keys. Merges into staging and small refunds run on their own, merges into main and larger refunds wait for a signed approval, and anything outside the policy is refused with a reason and an audit record.",
  handles: [
    "Turns a typed task into one structured proposal, then has a second vendor's model check it against the request",
    "Applies a policy in code: run, ask a person, or refuse",
    "Mints a GitHub App token for one repository and revokes it when the call returns",
    "Signs human approvals over the exact request, valid for five minutes",
    "Reads the real change from GitHub and refuses pull requests that touch files outside demo/",
  ],
  boundaries: [
    "The agent never holds a GitHub token or a Stripe key",
    "Never merges a pull request that edits the policy or anything outside demo/",
    "Never reuses an approval for a different or changed request",
    "Accepts Stripe test keys only",
  ],
  delivered: [
    { title: "Merged pull request", body: "Merged by the broker's own GitHub App, so the record on GitHub shows which identity acted." },
    { title: "Approval email", body: "An Approve or Decline email for anything the policy reserves for a person, naming the exact request." },
    { title: "Audit record", body: "One record per call tying together the request, the review, the policy decision, the credential and any approval." },
  ],
  deployment: {
    rules: [
      "Which branches run alone and which need a person",
      "The refund cap and who approves above it",
      "The folder the agent may change",
      "How long an approval stays valid",
    ],
    systems: ["GitHub App", "Vercel functions", "n8n", "Stripe", "Gmail"],
  },
  measures: ["Standing credentials held by agents (target: zero)", "Agent actions that needed a person", "Time from request to merge"],
  reliability: [
    "Tokens still valid after their call (target: zero)",
    "Merges outside policy (target: zero)",
    "Approvals used for a changed request (target: zero)",
  ],
  harness: {
    systems:
      "Production uses a GitHub App, a broker on Vercel, two models in n8n and a Stripe test key; the code is public at github.com/HackrLife/Privilege-Action-Agent. The demo simulates the same rules on a fictional repository.",
    controls: [
      "The broker is the only place a key exists",
      "Policy is code in one file, read on every call",
      "A token per call, scoped to one repository, revoked in a finally block",
      "Approvals are signatures over the request digest, with a five-minute expiry",
      "Changed files are read from GitHub, never inferred from the title",
    ],
  },
  ctaLine: "Want your agents acting on GitHub and Stripe without holding the keys?",
  graph: {
    nodes: [
      { id: "task", kind: "action", row: 0, title: "Task typed in n8n", input: "Plain-language request", rule: "One task per run", output: "Task text", failure: "—", system: "n8n form" },
      { id: "propose", kind: "action", row: 1, title: "Operator proposes the action", input: "Task text", rule: "Fixed format: action, number, branch or amount", output: "Proposal", failure: "Unclear task → action none", system: "Anthropic model (demo: simulated)" },
      { id: "review", kind: "action", row: 2, title: "Reviewer checks the proposal", input: "Task and proposal", rule: "Approve only an exact match", output: "Verdict", failure: "Mismatch → stop", system: "Gemini model (demo: simulated)" },
      { id: "policy", kind: "action", row: 3, title: "Broker applies policy", input: "Proposal and verdict", rule: "Run, ask a person, or refuse", output: "Decision", failure: "Outside policy → refused", system: "Vercel function (demo: simulated)" },
      { id: "token", kind: "action", row: 4, title: "Mint a credential for one action", input: "Allowed request", rule: "One repository, two permissions; Stripe key stays inside", output: "Short-lived token", failure: "Mint fails → nothing runs", system: "GitHub App (demo: simulated)" },
      { id: "act", kind: "action", row: 5, title: "Merge or refund, then audit", input: "Token and request", rule: "Act, revoke, write one audit record", output: "Merged PR or refund", failure: "Error → token still revoked", system: "GitHub / Stripe (demo: held outbox)" },
      { id: "b_reject", kind: "branch", row: 2, title: "Reviewer rejects", input: "Mismatched proposal", rule: "Stop before the broker", output: "No call made", failure: "—" },
      { id: "b_approval", kind: "branch", row: 3, title: "Needs a person", input: "Main branch or refund over the cap", rule: "Email Approve / Decline; sign the exact request", output: "Signed approval", failure: "Declined or expired → stop" },
      { id: "b_refuse", kind: "branch", row: 4.2, title: "Refused", input: "Outside policy or files outside demo/", rule: "Refuse with a reason; email it", output: "Refusal and audit", failure: "—" },
      { id: "c_policy", kind: "check", row: 3, title: "Policy and signature", input: "Request digest", rule: "Policy file; HMAC with 5-minute expiry", output: "Allow / pause / refuse", failure: "Changed or late → refused" },
      { id: "c_files", kind: "check", row: 4, title: "Real files, not the title", input: "GitHub file list", rule: "Every file inside demo/", output: "Pass / refuse", failure: "Any other file → refused" },
      { id: "c_revoke", kind: "check", row: 5, title: "Revoke on return", input: "Token", rule: "Delete the token in a finally block", output: "No live credential", failure: "—" },
    ],
    edges: [
      { from: "task", to: "propose", kind: "flow" },
      { from: "propose", to: "review", kind: "flow" },
      { from: "review", to: "policy", kind: "flow" },
      { from: "policy", to: "token", kind: "flow" },
      { from: "token", to: "act", kind: "flow" },
      { from: "review", to: "b_reject", kind: "return", label: "reject" },
      { from: "policy", to: "b_approval", kind: "return", label: "ask a person" },
      { from: "b_approval", to: "token", kind: "return", label: "signed approval" },
      { from: "policy", to: "b_refuse", kind: "return", label: "refuse" },
      { from: "c_policy", to: "policy", kind: "check" },
      { from: "c_files", to: "token", kind: "check" },
      { from: "c_revoke", to: "act", kind: "check" },
    ],
  },
  demo,
};
